<?php
declare(strict_types=1);

final class HttpError extends RuntimeException {}

function requestError(int $status, string $message): never {
    throw new HttpError($message, $status);
}

function jsonResponse(array $value, int $status = 200): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($value, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
}

function input(int $limit = 20000): array {
    $stream = fopen('php://input', 'rb');
    $raw = stream_get_contents($stream, $limit + 1);
    fclose($stream);
    if (strlen($raw) > $limit) {
        requestError(413, 'Слишком большой запрос');
    }
    try {
        $value = json_decode($raw === '' ? '{}' : $raw, true, flags: JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        requestError(400, 'Неверный формат данных');
    }
    if (!is_array($value)) {
        requestError(400, 'Неверный формат данных');
    }
    return $value;
}

function textValue(mixed $value): string {
    return is_string($value) ? trim($value) : '';
}

function textLength(string $value): int {
    return preg_match_all('/./us', $value);
}

function sql(PDO $db, string $query, array $params = []): PDOStatement {
    $statement = $db->prepare($query);
    foreach (array_values($params) as $index => $value) {
        $type = match (true) {
            is_int($value) => PDO::PARAM_INT,
            is_null($value) => PDO::PARAM_NULL,
            default => PDO::PARAM_STR,
        };
        $statement->bindValue($index + 1, $value, $type);
    }
    $statement->execute();
    return $statement;
}

function row(PDO $db, string $query, array $params = []): ?array {
    return sql($db, $query, $params)->fetch() ?: null;
}

function transaction(PDO $db, callable $work): mixed {
    $db->exec('BEGIN IMMEDIATE');
    try {
        $result = $work();
        $db->exec('COMMIT');
        return $result;
    } catch (Throwable $error) {
        $db->exec('ROLLBACK');
        throw $error;
    }
}

function nowMs(): int {
    return (int) floor(microtime(true) * 1000);
}

function makePasswordHash(string $password): string {
    return password_hash(hash('sha256', $password), PASSWORD_DEFAULT);
}

function matchesPassword(mixed $password, string $stored): bool {
    if (!is_string($password) || strlen($password) > 800) {
        return false;
    }
    if (preg_match('/^([a-f0-9]{32}):([a-f0-9]{128})$/D', $stored, $parts)) {
        if (!function_exists('sodium_crypto_pwhash_scryptsalsa208sha256')) {
            requestError(503, 'Для входа в аккаунт из старой базы включите расширение sodium в PHP');
        }
        $derived = sodium_crypto_pwhash_scryptsalsa208sha256(64, $password, $parts[1], 524288, 16777216);
        return hash_equals($parts[2], bin2hex($derived));
    }
    return password_verify(hash('sha256', $password), $stored);
}

function database(string $directory, bool $demo): PDO {
    if (!is_dir($directory) && !mkdir($directory, 0700, true) && !is_dir($directory)) {
        throw new RuntimeException('Не удалось создать каталог базы данных');
    }
    $db = new PDO('sqlite:' . $directory . DIRECTORY_SEPARATOR . 'polka.sqlite', options: [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $db->exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    $schemaVersion = (int) $db->query('PRAGMA user_version')->fetchColumn();
    $demoEmail = 'reader@test.local';
    if ($schemaVersion >= 1) {
        return $db;
    }

    $db->exec(file_get_contents(__DIR__ . '/schema.sql'));
    transaction($db, function () use ($db, $demo, $demoEmail) {
        foreach ([
            'books' => [
                'reading_status' => "TEXT NOT NULL DEFAULT 'planned'",
                'progress' => 'INTEGER NOT NULL DEFAULT 0',
                'cover_image' => 'TEXT',
            ],
            'reading_list' => ['last_opened_at' => 'INTEGER'],
        ] as $table => $required) {
            $available = array_column(sql($db, "PRAGMA table_info($table)")->fetchAll(), 'name');
            foreach ($required as $name => $definition) {
                if (!in_array($name, $available, true)) {
                    $db->exec("ALTER TABLE $table ADD COLUMN $name $definition");
                }
            }
        }

        $books = json_decode(file_get_contents(__DIR__ . '/books.json'), true, flags: JSON_THROW_ON_ERROR);
        foreach ($books as $book) {
            sql($db, 'INSERT INTO books(title,author,year,genre,description,color,reading_status,progress,cover_image)
                SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM books WHERE title=? AND owner_id IS NULL)',
                [...$book, $book[0]]);
        }
        if ($demo && !row($db, 'SELECT id FROM users WHERE email=?', [$demoEmail])) {
            sql($db, 'INSERT INTO users(name,email,password_hash) VALUES(?,?,?)', [
                'Тестовый читатель', $demoEmail, makePasswordHash('PerepletTest2026!'),
            ]);
            $userId = (int) $db->lastInsertId();
            foreach ($books as $book) {
                $id = (int) row($db, 'SELECT id FROM books WHERE title=? AND owner_id IS NULL ORDER BY id LIMIT 1', [$book[0]])['id'];
                sql($db, 'INSERT INTO reading_list(user_id,book_id,status,progress,last_opened_at) VALUES(?,?,?,?,?)', [
                    $userId, $id, $book[6], $book[7], $book[6] === 'reading' ? nowMs() : null,
                ]);
            }
        }
        $db->exec('PRAGMA user_version = 1');
    });
    return $db;
}

function sendBlob(PDO $db, string $query, array $params, string $missing): void {
    $file = row($db, $query, $params);
    if (!$file) {
        requestError(404, $missing);
    }
    header('Content-Type: ' . $file['mime']);
    header('Cache-Control: private, no-store');
    echo $file['content'];
}

function saveBlob(PDO $db, string $query, array $params, string $bytes): void {
    $statement = $db->prepare($query);
    foreach ($params as $index => $value) {
        $statement->bindValue($index + 1, $value, is_int($value) ? PDO::PARAM_INT : PDO::PARAM_STR);
    }
    $statement->bindValue(count($params) + 1, $bytes, PDO::PARAM_LOB);
    $statement->execute();
}

function readAttachment(mixed $upload, string $kind, int $limit): array {
    $encoded = is_array($upload) ? ($upload['base64'] ?? null) : null;
    $bytes = is_string($encoded) ? base64_decode($encoded, true) : false;
    $message = $kind === 'file' ? 'Выберите файл EPUB или TXT' : 'Выберите изображение JPG или PNG';
    if ($bytes === false || $bytes === '' || strlen($bytes) > $limit * 1024 * 1024) {
        requestError(400, "$message до $limit МБ");
    }
    if ($kind === 'file') {
        $mime = match ($upload['format'] ?? '') {
            'epub' => str_starts_with($bytes, "PK\x03\x04") ? 'application/epub+zip' : '',
            'txt' => 'text/plain; charset=utf-8',
            default => '',
        };
    } else {
        $mime = match (true) {
            str_starts_with($bytes, "\xff\xd8\xff") => 'image/jpeg',
            str_starts_with($bytes, "\x89PNG\r\n\x1a\n") => 'image/png',
            default => '',
        };
    }
    if ($mime === '') {
        requestError(400, "$message до $limit МБ");
    }
    return [$mime, $bytes];
}
