package app.bedrock;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONObject;

/**
 * WorkManager background worker: pushes queued Quick Capture notes to POST /v/<vault>/append (CRDT diff on server)
 * and runs a lightweight zero-DO-wake reachability check (GET /v/<vault>/whoami) on periodic intervals.
 */
public class SyncWorker extends Worker {

    private static final int TIMEOUT_MS = 15_000;

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        QuickCaptureStore.SyncConfig cfg = QuickCaptureStore.getSyncConfig(ctx);
        if (cfg.serverUrl.isEmpty() || cfg.vaultId.isEmpty()) {
            QuickCaptureStore.recordSyncResult(ctx, "no-vault");
            return Result.success();
        }

        String httpBase = cfg.serverUrl.replaceFirst("^ws(s?)://", "http$1://").replaceAll("/+$", "");
        String accessKey = QuickCaptureStore.readAccessKey(ctx, cfg.localVaultId);
        List<QuickCaptureStore.Item> pending = QuickCaptureStore.getPending(ctx);

        if (!pending.isEmpty()) {
            Set<String> pushed = new HashSet<>();
            for (QuickCaptureStore.Item item : pending) {
                try {
                    String url = httpBase + "/v/" + cfg.vaultId + "/append?user=" + encode(cfg.userName);
                    JSONObject body = new JSONObject();
                    body.put("path", QuickCaptureStore.resolveTargetPath(cfg, item));
                    body.put("text", QuickCaptureStore.formatCaptureLine(item));
                    int code = postJson(url, accessKey, body.toString());
                    if (code >= 200 && code < 300) {
                        pushed.add(item.id);
                    } else if (code == 401 || code == 403) {
                        QuickCaptureStore.removeIds(ctx, pushed);
                        QuickCaptureStore.recordSyncResult(ctx, "auth");
                        return Result.success(); // keep remaining items queued for in-app drain when user opens Bedrock
                    } else if (code == 404 || code == 405) {
                        QuickCaptureStore.removeIds(ctx, pushed);
                        QuickCaptureStore.recordSyncResult(ctx, "queued");
                        return Result.success();
                    } else {
                        QuickCaptureStore.removeIds(ctx, pushed);
                        QuickCaptureStore.recordSyncResult(ctx, "retry");
                        return Result.retry();
                    }
                } catch (IOException e) {
                    QuickCaptureStore.removeIds(ctx, pushed);
                    QuickCaptureStore.recordSyncResult(ctx, "offline");
                    return Result.retry();
                } catch (Exception e) {
                    QuickCaptureStore.removeIds(ctx, pushed);
                    QuickCaptureStore.recordSyncResult(ctx, "error");
                    return Result.success();
                }
            }
            QuickCaptureStore.removeIds(ctx, pushed);
            QuickCaptureStore.recordSyncResult(ctx, "pushed:" + pushed.size());
            return Result.success();
        }

        // Periodic background check: hits Worker /whoami without waking Durable Object (Cloudflare Free friendly).
        try {
            String url = httpBase + "/v/" + cfg.vaultId + "/whoami?user=" + encode(cfg.userName);
            int code = getStatus(url, accessKey);
            if (code >= 200 && code < 300) {
                QuickCaptureStore.recordSyncResult(ctx, "ok");
                return Result.success();
            }
            if (code == 401 || code == 403) {
                QuickCaptureStore.recordSyncResult(ctx, "auth");
                return Result.success();
            }
            QuickCaptureStore.recordSyncResult(ctx, "http:" + code);
            return Result.retry();
        } catch (IOException e) {
            QuickCaptureStore.recordSyncResult(ctx, "offline");
            return Result.retry();
        }
    }

    private static int postJson(String targetUrl, String accessKey, String json) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(targetUrl).openConnection();
        try {
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(TIMEOUT_MS);
            conn.setReadTimeout(TIMEOUT_MS);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            if (accessKey != null && !accessKey.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + accessKey);
            }
            byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(bytes);
            }
            return conn.getResponseCode();
        } finally {
            conn.disconnect();
        }
    }

    private static int getStatus(String targetUrl, String accessKey) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(targetUrl).openConnection();
        try {
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(TIMEOUT_MS);
            conn.setReadTimeout(TIMEOUT_MS);
            if (accessKey != null && !accessKey.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + accessKey);
            }
            return conn.getResponseCode();
        } finally {
            conn.disconnect();
        }
    }

    private static String encode(String s) {
        try {
            return URLEncoder.encode(s == null ? "" : s, "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }
}
