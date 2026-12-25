<?php
declare(strict_types=1);

require __DIR__ . '/src/bootstrap.php';
require __DIR__ . '/src/api.php';

header('X-Content-Type-Options: nosniff');
$route = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    if (str_starts_with($route, '/api/')) {
        $demo = getenv('PEREPLET_DEMO') === '1';
        $base = getenv('PEREPLET_DATA_DIR') ?: __DIR__ . '/data';
        $db = database($demo ? $base . '/demo' : $base, $demo);
        api($db, $route, $method);
        return;
    }

    if (!in_array($method, ['GET', 'HEAD'], true)) {
        requestError(405, 'Метод не поддерживается');
    }
    $relative = match ($route) {
        '/' => 'home.html',
        '/library' => 'index.html',
        '/login', '/register' => 'auth.html',
        default => rawurldecode(ltrim($route, '/')),
    };
    $types = [
        'html' => 'text/html; charset=utf-8',
        'css' => 'text/css; charset=utf-8',
        'js' => 'text/javascript; charset=utf-8',
        'epub' => 'application/epub+zip',
        'txt' => 'text/plain; charset=utf-8',
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'svg' => 'image/svg+xml',
        'ico' => 'image/x-icon',
    ];
    $root = realpath(__DIR__ . '/public');
    $file = str_contains($relative, "\0") ? false : realpath($root . DIRECTORY_SEPARATOR . $relative);
    $type = $file ? ($types[strtolower(pathinfo($file, PATHINFO_EXTENSION))] ?? null) : null;
    if (!$file || !str_starts_with($file, $root . DIRECTORY_SEPARATOR) || !is_file($file) || !$type) {
        requestError(404, 'Страница не найдена');
    }
    header('Content-Type: ' . $type);
    header('Content-Length: ' . filesize($file));
    if ($method === 'GET') {
        readfile($file);
    }
} catch (HttpError $error) {
    jsonResponse(['error' => $error->getMessage()], $error->getCode());
} catch (Throwable $error) {
    error_log((string) $error);
    jsonResponse(['error' => 'Что-то пошло не так'], 500);
}
