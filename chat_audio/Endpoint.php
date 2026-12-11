<?php

declare(strict_types=1);

namespace ManagerShared\ChatAudio;

require_once __DIR__ . '/AudioMessage.php';

final class Endpoint
{
    public static function run(int $userId, ?int $tenantId, string $csrf): never
    {
        header('Cache-Control: private, no-store');
        header('X-Content-Type-Options: nosniff');
        try {
            $service = new AudioMessage(\App\Core\Database::getManagerConnection());
            if (($_SERVER['REQUEST_METHOD'] ?? '') === 'GET') {
                $audio = $service->playback((string) ($_GET['id'] ?? ''), $userId, $tenantId);
                session_write_close();
                $data = $audio['audio_data'];
                $length = strlen($data);
                $start = 0;
                $end = $length - 1;
                header('Accept-Ranges: bytes');
                if (isset($_SERVER['HTTP_RANGE'])) {
                    if (!preg_match('/\Abytes=(\d*)-(\d*)\z/', $_SERVER['HTTP_RANGE'], $range)
                        || ($range[1] === '' && $range[2] === '')) {
                        header("Content-Range: bytes */$length");
                        http_response_code(416);
                        exit;
                    }
                    if ($range[1] === '') {
                        $start = max(0, $length - (int) $range[2]);
                    } else {
                        $start = (int) $range[1];
                        $end = $range[2] === '' ? $end : min($end, (int) $range[2]);
                    }
                    if ($start > $end || $start >= $length) {
                        header("Content-Range: bytes */$length");
                        http_response_code(416);
                        exit;
                    }
                    http_response_code(206);
                    header("Content-Range: bytes $start-$end/$length");
                }
                header('Content-Type: ' . $audio['mime_type']);
                header('Content-Length: ' . ($end - $start + 1));
                echo substr($data, $start, $end - $start + 1);
                exit;
            }
            if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
                header('Allow: GET, POST');
                self::json(['message' => 'Método não permitido.'], 405);
            }
            if ($csrf === '' || !hash_equals($csrf, (string) ($_SERVER['HTTP_X_CHAT_AUDIO_CSRF'] ?? ''))
                || (string) ($_POST['tenant_id'] ?? '') !== (string) $tenantId) {
                self::json(['message' => 'A sessão mudou. Atualize a página antes de enviar áudio.'], 403);
            }
            $file = $_FILES['audio'] ?? [];
            if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
                self::json(['message' => 'Não foi possível receber o áudio. Limite: 4 MB.'], 413);
            }
            if (!is_uploaded_file((string) ($file['tmp_name'] ?? '')) || (int) ($file['size'] ?? 0) > AudioMessage::MAX_BYTES) {
                self::json(['message' => 'Arquivo de áudio inválido ou acima de 4 MB.'], 422);
            }
            $data = file_get_contents($file['tmp_name'], false, null, 0, AudioMessage::MAX_BYTES + 1);
            $token = $service->upload((string) ($_POST['channel'] ?? ''), (int) ($_POST['chat_id'] ?? 0), $userId, $tenantId, (string) $data);
            self::json(['audio_token' => $token]);
        } catch (\DomainException $error) {
            self::json(['message' => $error->getMessage()], $error->getCode());
        } catch (\Throwable $error) {
            error_log('Chat audio failed: ' . get_class($error) . ' (' . $error->getCode() . ')');
            self::json(['message' => 'Não foi possível acessar o áudio. Tente novamente.'], 503);
        }
    }

    private static function json(array $data, int $status = 200): never
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=UTF-8');
        echo json_encode($data, JSON_INVALID_UTF8_SUBSTITUTE);
        exit;
    }
}
