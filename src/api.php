<?php
declare(strict_types=1);

const BOOK_STATUSES = ['planned', 'reading', 'finished'];

function currentUser(PDO $db): ?array {
    $token = $_COOKIE['polka_session'] ?? '';
    if (!is_string($token) || !preg_match('/^[a-f0-9]{64}$/D', $token)) {
        return null;
    }
    $user = row($db, 'SELECT u.id,u.name,u.email,u.created_at,
        EXISTS(SELECT 1 FROM user_avatars a WHERE a.user_id=u.id) AS hasAvatar
        FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?',
        [hash('sha256', $token), nowMs()]);
    if ($user) {
        $user['hasAvatar'] = (bool) $user['hasAvatar'];
    }
    return $user;
}

function requireAccount(?array $user): int {
    if (!$user) {
        requestError(401, 'Войдите в аккаунт, чтобы продолжить');
    }
    return $user['id'];
}

function writeSessionCookie(string $token, int $expires): void {
    setcookie('polka_session', $token, [
        'expires' => $expires, 'path' => '/', 'httponly' => true,
        'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off',
        'samesite' => 'Lax',
    ]);
}

function startSession(PDO $db, int $id): void {
    $token = bin2hex(random_bytes(32));
    $expires = time() + 30 * 86400;
    sql($db, 'DELETE FROM sessions WHERE expires_at<?', [nowMs()]);
    sql($db, 'INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)', [
        hash('sha256', $token), $id, $expires * 1000,
    ]);
    writeSessionCookie($token, $expires);
}

function validateName(string $name): void {
    if (textLength($name) < 2 || textLength($name) > 48) {
        requestError(400, 'Имя должно содержать от 2 до 48 символов');
    }
}

function validateEmail(string $email): void {
    if (strlen($email) > 160 || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
        requestError(400, 'Введите корректную почту');
    }
}

function validatePassword(mixed $password): void {
    if (!is_string($password) || textLength($password) < 8 || textLength($password) > 200) {
        requestError(400, 'Пароль должен содержать от 8 до 200 символов');
    }
}

function registerUser(PDO $db): void {
    $data = input();
    $name = textValue($data['name'] ?? '');
    $email = strtolower(textValue($data['email'] ?? ''));
    $password = $data['password'] ?? '';
    validateName($name);
    validateEmail($email);
    validatePassword($password);
    $passwordHash = makePasswordHash($password);
    $id = transaction($db, function () use ($db, $name, $email, $passwordHash) {
        if (row($db, 'SELECT id FROM users WHERE email=?', [$email])) {
            requestError(409, 'Аккаунт с такой почтой уже существует');
        }
        sql($db, 'INSERT INTO users(name,email,password_hash) VALUES(?,?,?)', [$name, $email, $passwordHash]);
        return (int) $db->lastInsertId();
    });
    startSession($db, $id);
    jsonResponse(['user' => ['id' => $id, 'name' => $name, 'email' => $email]], 201);
}

function loginUser(PDO $db): void {
    $data = input();
    $email = strtolower(textValue($data['email'] ?? ''));
    $password = $data['password'] ?? '';
    $user = row($db, 'SELECT id,name,email,password_hash FROM users WHERE email=?', [$email]);
    if (!$user || !matchesPassword($password, $user['password_hash'])) {
        requestError(401, 'Почта или пароль не подошли');
    }
    if (str_contains($user['password_hash'], ':') || password_needs_rehash($user['password_hash'], PASSWORD_DEFAULT)) {
        sql($db, 'UPDATE users SET password_hash=? WHERE id=? AND password_hash=?', [
            makePasswordHash($password), $user['id'], $user['password_hash'],
        ]);
    }
    unset($user['password_hash']);
    startSession($db, $user['id']);
    jsonResponse(['user' => $user]);
}

function updateAccount(PDO $db, array $user): void {
    $data = input(3 * 1024 * 1024);
    $name = textValue($data['name'] ?? $user['name']);
    $email = strtolower(textValue($data['email'] ?? $user['email']));
    $password = $data['newPassword'] ?? '';
    validateName($name);
    validateEmail($email);
    if ($password !== '') {
        validatePassword($password);
    }
    $avatar = isset($data['avatar']) ? readAttachment($data['avatar'], 'avatar', 2) : null;

    transaction($db, function () use ($db, $user, $data, $name, $email, $password, $avatar) {
        $id = $user['id'];
        $account = row($db, 'SELECT email,password_hash FROM users WHERE id=?', [$id]);
        if (!$account) {
            requestError(401, 'Войдите в аккаунт');
        }
        $sensitive = $email !== $account['email'] || $password !== '';
        if ($sensitive && !matchesPassword($data['currentPassword'] ?? '', $account['password_hash'])) {
            requestError(400, 'Укажите верный текущий пароль');
        }
        if (row($db, 'SELECT id FROM users WHERE email=? AND id<>?', [$email, $id])) {
            requestError(409, 'Эта почта уже используется');
        }
        sql($db, 'UPDATE users SET name=?,email=?,password_hash=? WHERE id=?', [
            $name, $email, $password !== '' ? makePasswordHash($password) : $account['password_hash'], $id,
        ]);
        if ($avatar) {
            saveBlob($db, 'INSERT INTO user_avatars VALUES(?,?,?)
                ON CONFLICT(user_id) DO UPDATE SET mime=excluded.mime,content=excluded.content', [$id, $avatar[0]], $avatar[1]);
        }
        if ($sensitive) {
            sql($db, 'DELETE FROM sessions WHERE user_id=? AND token_hash<>?', [$id, hash('sha256', $_COOKIE['polka_session'])]);
        }
    });
    jsonResponse(['user' => [...$user, 'name' => $name, 'email' => $email, 'hasAvatar' => $user['hasAvatar'] || $avatar !== null]]);
}

function books(PDO $db, int $userId, ?int $bookId = null): array {
    $where = $bookId === null ? '' : ' AND b.id=?';
    $params = [$userId, $userId, $userId, $userId];
    if ($bookId !== null) {
        $params[] = $bookId;
    }
    $rows = sql($db, 'SELECT b.*, COALESCE(r.status,b.reading_status) AS active_status,
        COALESCE(r.progress,b.progress) AS active_progress, r.last_opened_at, p.changes AS preferences,
        EXISTS(SELECT 1 FROM favorites WHERE book_id=b.id AND user_id=?) AS isFavorite,
        EXISTS(SELECT 1 FROM book_files WHERE book_id=b.id AND kind=\'file\') AS hasFile,
        EXISTS(SELECT 1 FROM book_files WHERE book_id=b.id AND kind=\'cover\') AS hasCover
        FROM books b LEFT JOIN reading_list r ON r.book_id=b.id AND r.user_id=?
        LEFT JOIN book_preferences p ON p.book_id=b.id AND p.user_id=?
        WHERE COALESCE(p.hidden,0)=0 AND (b.owner_id IS NULL OR b.owner_id=? )' . $where, $params)->fetchAll();
    foreach ($rows as &$book) {
        $book['originalTitle'] = $book['title'];
        $book['reading_status'] = $book['active_status'];
        $book['progress'] = $book['active_progress'];
        $book['isMine'] = $userId !== 0 && $book['owner_id'] === $userId;
        $book['canManage'] = $userId !== 0;
        foreach (['isFavorite', 'hasFile', 'hasCover'] as $field) {
            $book[$field] = (bool) $book[$field];
        }
        if ($book['preferences']) {
            $preferences = json_decode($book['preferences'], true);
            foreach (['title','author','year','genre','description','color'] as $key) {
                if (isset($preferences[$key])) {
                    $book[$key] = $preferences[$key];
                }
            }
        }
        unset($book['active_status'], $book['active_progress'], $book['preferences']);
    }
    return $rows;
}

function requireBook(PDO $db, int $userId, int $id): array {
    $book = books($db, $userId, $id)[0] ?? null;
    if (!$book) {
        requestError(404, 'Книга не найдена');
    }
    return $book;
}

function listedBooks(PDO $db, int $userId): void {
    $query = textValue($_GET['q'] ?? '');
    $genre = textValue($_GET['genre'] ?? '');
    $status = textValue($_GET['status'] ?? '');
    $favorites = ($_GET['favorites'] ?? '') === '1';
    $list = array_values(array_filter(books($db, $userId), static fn(array $book): bool =>
        (!$favorites || $book['isFavorite']) &&
        ($query === '' || stripos($book['title'], $query) !== false || stripos($book['author'], $query) !== false) &&
        ($genre === '' || $book['genre'] === $genre) &&
        (!in_array($status, BOOK_STATUSES, true) || $book['reading_status'] === $status)
    ));
    $sort = $_GET['sort'] ?? 'popular';
    if ($sort === 'new') {
        usort($list, static fn(array $a, array $b): int => [$b['year'], $b['id']] <=> [$a['year'], $a['id']]);
    } elseif ($sort === 'title') {
        usort($list, static fn(array $a, array $b): int => strcasecmp($a['title'], $b['title']));
    } else {
        $counts = sql($db, 'SELECT book_id,COUNT(*) AS total FROM favorites GROUP BY book_id')->fetchAll(PDO::FETCH_KEY_PAIR);
        usort($list, static fn(array $a, array $b): int =>
            (($counts[$b['id']] ?? 0) <=> ($counts[$a['id']] ?? 0)) ?: ($a['id'] <=> $b['id']));
    }
    jsonResponse(['books' => $list, 'total' => count($list)]);
}

function bookFields(array $data, array $existing = []): array {
    $fields = [];
    foreach (['title' => '', 'author' => '', 'genre' => 'Книга', 'description' => '', 'color' => '#421817'] as $key => $default) {
        $fields[$key] = textValue($data[$key] ?? $existing[$key] ?? $default);
    }
    $fields['year'] = filter_var($data['year'] ?? $existing['year'] ?? date('Y'), FILTER_VALIDATE_INT);
    foreach (['title' => [1,120], 'author' => [1,100], 'genre' => [2,60], 'description' => [10,1200]] as $key => [$min, $max]) {
        $length = textLength($fields[$key]);
        if ($length < $min || $length > $max) {
            requestError(400, 'Проверьте название, автора, жанр и описание книги');
        }
    }
    if (!$fields['year'] || $fields['year'] < 1 || $fields['year'] > (int) date('Y') || !preg_match('/^#[a-f0-9]{6}$/iD', $fields['color'])) {
        requestError(400, 'Проверьте год и цвет обложки');
    }
    return $fields;
}

function fieldValues(array $fields): array {
    return [$fields['title'], $fields['author'], $fields['year'], $fields['genre'], $fields['description'], $fields['color']];
}

function createBook(PDO $db, int $userId): void {
    $data = input(22 * 1024 * 1024);
    $fields = bookFields($data);
    $status = $data['status'] ?? 'planned';
    if (!in_array($status, BOOK_STATUSES, true)) {
        requestError(400, 'Выберите статус книги');
    }
    $files = [];
    foreach (['file' => 12, 'cover' => 3] as $kind => $limit) {
        if (isset($data[$kind])) {
            $files[$kind] = readAttachment($data[$kind], $kind, $limit);
        }
    }
    $id = transaction($db, function () use ($db, $fields, $userId, $status, $files) {
        sql($db, 'INSERT INTO books(title,author,year,genre,description,color,owner_id,reading_status,progress)
            VALUES(?,?,?,?,?,?,?,?,?)', [...fieldValues($fields), $userId, $status, $status === 'finished' ? 100 : 0]);
        $id = (int) $db->lastInsertId();
        foreach ($files as $kind => [$mime, $content]) {
            saveBlob($db, 'INSERT INTO book_files VALUES(?,?,?,?)', [$id, $kind, $mime], $content);
        }
        return $id;
    });
    jsonResponse(['book' => requireBook($db, $userId, $id)], 201);
}

function updateBook(PDO $db, int $userId, int $id): void {
    $book = requireBook($db, $userId, $id);
    $fields = bookFields(input(), $book);
    if ($book['isMine']) {
        sql($db, 'UPDATE books SET title=?,author=?,year=?,genre=?,description=?,color=? WHERE id=? AND owner_id=?',
            [...fieldValues($fields), $id, $userId]);
    } else {
        sql($db, 'INSERT INTO book_preferences(user_id,book_id,changes) VALUES(?,?,?)
            ON CONFLICT(user_id,book_id) DO UPDATE SET changes=excluded.changes',
            [$userId, $id, json_encode($fields, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)]);
    }
    jsonResponse(['book' => requireBook($db, $userId, $id)]);
}

function removeBook(PDO $db, int $userId, int $id): void {
    $book = requireBook($db, $userId, $id);
    if ($book['isMine']) {
        sql($db, 'DELETE FROM books WHERE id=? AND owner_id=?', [$id, $userId]);
    } else {
        sql($db, 'INSERT INTO book_preferences(user_id,book_id,hidden) VALUES(?,?,1)
            ON CONFLICT(user_id,book_id) DO UPDATE SET hidden=1', [$userId, $id]);
    }
    jsonResponse(['ok' => true]);
}

function recordReading(PDO $db, int $userId, int $id, string $method): void {
    $book = requireBook($db, $userId, $id);
    if ($method === 'POST') {
        sql($db, 'INSERT INTO reading_list(user_id,book_id,status,progress,last_opened_at) VALUES(?,?,?,?,?)
            ON CONFLICT(user_id,book_id) DO UPDATE SET last_opened_at=MAX(COALESCE(reading_list.last_opened_at,0),excluded.last_opened_at)',
            [$userId, $id, $book['reading_status'], $book['progress'], nowMs()]);
    } else {
        $data = input();
        $status = $data['status'] ?? '';
        $progress = filter_var($data['progress'] ?? null, FILTER_VALIDATE_INT);
        if (!in_array($status, BOOK_STATUSES, true) || $progress === false || $progress < 0 || $progress > 100) {
            requestError(400, 'Укажите статус книги и прогресс от 0 до 100');
        }
        sql($db, 'INSERT INTO reading_list(user_id,book_id,status,progress) VALUES(?,?,?,?)
            ON CONFLICT(user_id,book_id) DO UPDATE SET status=excluded.status,progress=excluded.progress',
            [$userId, $id, $status, $progress]);
    }
    jsonResponse(['ok' => true]);
}

function api(PDO $db, string $route, string $method): void {
    $user = currentUser($db);
    $userId = $user['id'] ?? 0;
    switch ($method . ' ' . $route) {
        case 'GET /api/me':
            jsonResponse(['user' => $user]);
            return;
        case 'PATCH /api/me':
            requireAccount($user);
            updateAccount($db, $user);
            return;
        case 'GET /api/me/avatar':
            sendBlob($db, 'SELECT mime,content FROM user_avatars WHERE user_id=?', [$userId], 'Аватар не загружен');
            return;
        case 'POST /api/register':
            registerUser($db);
            return;
        case 'POST /api/login':
            loginUser($db);
            return;
        case 'POST /api/logout':
            if ($user) {
                sql($db, 'DELETE FROM sessions WHERE token_hash=?', [hash('sha256', $_COOKIE['polka_session'])]);
            }
            writeSessionCookie('', time() - 86400);
            jsonResponse(['ok' => true]);
            return;
        case 'GET /api/genres':
            $genres = array_count_values(array_column(books($db, $userId), 'genre'));
            ksort($genres);
            jsonResponse(['genres' => array_map(static fn(string $genre, int $count): array => compact('genre', 'count'), array_keys($genres), array_values($genres))]);
            return;
        case 'GET /api/books':
            listedBooks($db, $userId);
            return;
        case 'POST /api/books':
            createBook($db, requireAccount($user));
            return;
    }
    if (preg_match('~^/api/books/(\d+)(?:/(file|cover|reading|favorite))?$~D', $route, $match)) {
        $id = (int) $match[1];
        $action = $match[2] ?? '';
        if ($method === 'GET' && in_array($action, ['file', 'cover'], true)) {
            sendBlob($db, 'SELECT f.mime,f.content FROM book_files f JOIN books b ON b.id=f.book_id
                WHERE f.book_id=? AND f.kind=? AND b.owner_id=?', [$id, $action, $userId], 'Файл не найден');
            return;
        }
        if ($action === 'reading' && in_array($method, ['POST','PATCH'], true)) {
            recordReading($db, requireAccount($user), $id, $method);
            return;
        }
        if ($action === 'favorite' && in_array($method, ['POST','DELETE'], true)) {
            requireAccount($user);
            requireBook($db, $userId, $id);
            $favorite = $method === 'POST';
            $query = $favorite ? 'INSERT OR IGNORE INTO favorites(user_id,book_id) VALUES(?,?)'
                : 'DELETE FROM favorites WHERE user_id=? AND book_id=?';
            sql($db, $query, [$userId, $id]);
            jsonResponse(['isFavorite' => $favorite]);
            return;
        }
        if ($action === '' && $method === 'PATCH') {
            updateBook($db, requireAccount($user), $id);
            return;
        }
        if ($action === '' && $method === 'DELETE') {
            removeBook($db, requireAccount($user), $id);
            return;
        }
    }
    requestError(404, 'Метод не найден');
}
