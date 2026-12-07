package app.bedrock;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import com.whitestein.securestorage.PasswordStorageHelper;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Thread-safe local queue for Android Quick Capture entries + WorkManager sync configuration.
 * Access keys are never duplicated here: SyncWorker reads them directly from Android Keystore.
 */
final class QuickCaptureStore {

    private static final String PREFS = "bedrock_quick_capture";
    private static final String KEY_PENDING = "pending";
    private static final String KEY_LOCAL_VAULT_ID = "localVaultId";
    private static final String KEY_SERVER_URL = "serverUrl";
    private static final String KEY_VAULT_ID = "vaultId";
    private static final String KEY_USER_NAME = "userName";
    private static final String KEY_INBOX_PATH = "inboxPath";
    private static final String KEY_DAILY_FOLDER = "dailyFolder";
    private static final String KEY_DAILY_FORMAT = "dailyFormat";
    private static final String KEY_INTERVAL_MIN = "intervalMinutes";
    private static final String KEY_WIFI_ONLY = "wifiOnly";
    private static final String KEY_LAST_SYNC_AT = "lastSyncAt";
    private static final String KEY_LAST_SYNC_STATUS = "lastSyncStatus";

    private static final String PERIODIC_WORK_NAME = "bedrock_periodic_sync";
    private static final String IMMEDIATE_WORK_NAME = "bedrock_immediate_sync";

    static final class Item {
        final String id;
        final String text;
        final String target; // "inbox" | "daily"
        final long createdAt;

        Item(String id, String text, String target, long createdAt) {
            this.id = id;
            this.text = text;
            this.target = target;
            this.createdAt = createdAt;
        }
    }

    static final class SyncConfig {
        final String localVaultId;
        final String serverUrl;
        final String vaultId;
        final String userName;
        final String inboxPath;
        final String dailyFolder;
        final String dailyFormat;
        final int intervalMinutes;
        final boolean wifiOnly;
        final long lastSyncAt;
        final String lastSyncStatus;

        SyncConfig(
            String localVaultId,
            String serverUrl,
            String vaultId,
            String userName,
            String inboxPath,
            String dailyFolder,
            String dailyFormat,
            int intervalMinutes,
            boolean wifiOnly,
            long lastSyncAt,
            String lastSyncStatus
        ) {
            this.localVaultId = localVaultId;
            this.serverUrl = serverUrl;
            this.vaultId = vaultId;
            this.userName = userName;
            this.inboxPath = inboxPath;
            this.dailyFolder = dailyFolder;
            this.dailyFormat = dailyFormat;
            this.intervalMinutes = intervalMinutes;
            this.wifiOnly = wifiOnly;
            this.lastSyncAt = lastSyncAt;
            this.lastSyncStatus = lastSyncStatus;
        }
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static synchronized Item addCapture(Context ctx, String text, String target) {
        String cleanText = text == null ? "" : text.trim();
        String cleanTarget = "daily".equals(target) ? "daily" : "inbox";
        Item item = new Item(UUID.randomUUID().toString(), cleanText, cleanTarget, System.currentTimeMillis());
        List<Item> all = getPending(ctx);
        all.add(item);
        writePending(ctx, all);
        QuickCaptureWidget.updateAll(ctx);
        enqueueImmediate(ctx);
        return item;
    }

    static synchronized List<Item> getPending(Context ctx) {
        List<Item> out = new ArrayList<>();
        String raw = prefs(ctx).getString(KEY_PENDING, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String id = o.optString("id", "");
                String text = o.optString("text", "");
                String target = "daily".equals(o.optString("target")) ? "daily" : "inbox";
                long createdAt = o.optLong("createdAt", System.currentTimeMillis());
                if (!id.isEmpty() && !text.isEmpty()) out.add(new Item(id, text, target, createdAt));
            }
        } catch (Exception ignored) {}
        return out;
    }

    static synchronized List<Item> takeAllPending(Context ctx) {
        List<Item> items = getPending(ctx);
        if (!items.isEmpty()) {
            writePending(ctx, new ArrayList<>());
            QuickCaptureWidget.updateAll(ctx);
        }
        return items;
    }

    static synchronized void removeIds(Context ctx, Set<String> doneIds) {
        if (doneIds.isEmpty()) return;
        List<Item> remaining = new ArrayList<>();
        for (Item it : getPending(ctx)) {
            if (!doneIds.contains(it.id)) remaining.add(it);
        }
        writePending(ctx, remaining);
        QuickCaptureWidget.updateAll(ctx);
    }

    static synchronized int pendingCount(Context ctx) {
        return getPending(ctx).size();
    }

    private static void writePending(Context ctx, List<Item> items) {
        JSONArray arr = new JSONArray();
        for (Item it : items) {
            try {
                JSONObject o = new JSONObject();
                o.put("id", it.id);
                o.put("text", it.text);
                o.put("target", it.target);
                o.put("createdAt", it.createdAt);
                arr.put(o);
            } catch (Exception ignored) {}
        }
        prefs(ctx).edit().putString(KEY_PENDING, arr.toString()).apply();
    }

    static synchronized SyncConfig getSyncConfig(Context ctx) {
        SharedPreferences p = prefs(ctx);
        return new SyncConfig(
            p.getString(KEY_LOCAL_VAULT_ID, ""),
            p.getString(KEY_SERVER_URL, ""),
            p.getString(KEY_VAULT_ID, ""),
            p.getString(KEY_USER_NAME, ""),
            p.getString(KEY_INBOX_PATH, "Inbox.md"),
            p.getString(KEY_DAILY_FOLDER, ""),
            p.getString(KEY_DAILY_FORMAT, "YYYY-MM-DD"),
            p.getInt(KEY_INTERVAL_MIN, 0),
            p.getBoolean(KEY_WIFI_ONLY, false),
            p.getLong(KEY_LAST_SYNC_AT, 0L),
            p.getString(KEY_LAST_SYNC_STATUS, "")
        );
    }

    static synchronized SyncConfig saveSyncConfig(
        Context ctx,
        String localVaultId,
        String serverUrl,
        String vaultId,
        String userName,
        String inboxPath,
        String dailyFolder,
        String dailyFormat,
        Integer intervalMinutes,
        Boolean wifiOnly
    ) {
        SharedPreferences p = prefs(ctx);
        SharedPreferences.Editor ed = p.edit();
        if (localVaultId != null) ed.putString(KEY_LOCAL_VAULT_ID, localVaultId);
        if (serverUrl != null) ed.putString(KEY_SERVER_URL, serverUrl);
        if (vaultId != null) ed.putString(KEY_VAULT_ID, vaultId);
        if (userName != null) ed.putString(KEY_USER_NAME, userName);
        if (inboxPath != null) {
            String clean = sanitizeInboxPath(inboxPath);
            ed.putString(KEY_INBOX_PATH, clean);
        }
        if (dailyFolder != null) ed.putString(KEY_DAILY_FOLDER, dailyFolder.trim());
        if (dailyFormat != null && !dailyFormat.trim().isEmpty()) ed.putString(KEY_DAILY_FORMAT, dailyFormat.trim());
        if (intervalMinutes != null) ed.putInt(KEY_INTERVAL_MIN, Math.max(0, intervalMinutes));
        if (wifiOnly != null) ed.putBoolean(KEY_WIFI_ONLY, wifiOnly);
        ed.apply();

        SyncConfig cfg = getSyncConfig(ctx);
        schedulePeriodic(ctx, cfg);
        return cfg;
    }

    static synchronized void recordSyncResult(Context ctx, String status) {
        prefs(ctx).edit().putLong(KEY_LAST_SYNC_AT, System.currentTimeMillis()).putString(KEY_LAST_SYNC_STATUS, status).apply();
        QuickCaptureWidget.updateAll(ctx);
    }

    static void schedulePeriodic(Context ctx, SyncConfig cfg) {
        WorkManager wm = WorkManager.getInstance(ctx.getApplicationContext());
        if (cfg.intervalMinutes <= 0 || cfg.serverUrl.isEmpty() || cfg.vaultId.isEmpty()) {
            wm.cancelUniqueWork(PERIODIC_WORK_NAME);
            return;
        }
        long minutes = Math.max(15L, cfg.intervalMinutes);
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(cfg.wifiOnly ? NetworkType.UNMETERED : NetworkType.CONNECTED)
            .build();
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(SyncWorker.class, minutes, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
            .build();
        wm.enqueueUniquePeriodicWork(PERIODIC_WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, req);
    }

    static void enqueueImmediate(Context ctx) {
        Constraints constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(SyncWorker.class)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build();
        WorkManager.getInstance(ctx.getApplicationContext()).enqueueUniqueWork(IMMEDIATE_WORK_NAME, ExistingWorkPolicy.REPLACE, req);
    }

    static String sanitizeInboxPath(String raw) {
        String clean = raw == null ? "" : raw.trim().replace('\\', '/').replaceAll("^/+", "");
        if (clean.isEmpty() || clean.contains("..")) return "Inbox.md";
        return clean.toLowerCase(Locale.ROOT).endsWith(".md") ? clean : clean + ".md";
    }

    static String resolveTargetPath(SyncConfig cfg, Item item) {
        if (!"daily".equals(item.target)) return sanitizeInboxPath(cfg.inboxPath);
        String javaPattern = momentToJavaDate(cfg.dailyFormat.isEmpty() ? "YYYY-MM-DD" : cfg.dailyFormat);
        String name;
        try {
            name = new SimpleDateFormat(javaPattern, Locale.US).format(new Date(item.createdAt));
        } catch (Exception e) {
            name = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(item.createdAt));
        }
        String folder = cfg.dailyFolder == null ? "" : cfg.dailyFolder.trim().replace('\\', '/').replaceAll("^/+|/+$", "");
        String path = folder.isEmpty() ? name + ".md" : folder + "/" + name + ".md";
        return path.contains("..") ? name + ".md" : path;
    }

    static String formatCaptureLine(Item item) {
        String time = new SimpleDateFormat("HH:mm", Locale.US).format(new Date(item.createdAt));
        String[] lines = item.text.replace("\r\n", "\n").replace('\r', '\n').trim().split("\n");
        if (lines.length == 0) return "";
        StringBuilder sb = new StringBuilder("- ").append(time).append(' ').append(lines[0]);
        for (int i = 1; i < lines.length; i++) {
            sb.append("\n  ").append(lines[i]);
        }
        return sb.toString();
    }

    /** Reads the active vault's access key directly from the existing Android Keystore entry (never stored in plain prefs). */
    static String readAccessKey(Context ctx, String localVaultId) {
        if (localVaultId == null || localVaultId.isEmpty()) return null;
        try {
            PasswordStorageHelper helper = new PasswordStorageHelper(ctx.getApplicationContext());
            byte[] data = helper.getData("key." + localVaultId);
            if (data != null && data.length > 0) return new String(data, StandardCharsets.UTF_8);
        } catch (Exception ignored) {}
        return null;
    }

    private static String momentToJavaDate(String fmt) {
        // Basic Moment tokens used in Daily Notes (YYYY, YY, MM, DD, dddd, ddd) -> SimpleDateFormat pattern.
        StringBuilder out = new StringBuilder();
        int i = 0;
        while (i < fmt.length()) {
            if (fmt.charAt(i) == '[') {
                int end = fmt.indexOf(']', i + 1);
                if (end > i) {
                    out.append('\'').append(fmt.substring(i + 1, end).replace("'", "''")).append('\'');
                    i = end + 1;
                    continue;
                }
            }
            if (fmt.startsWith("YYYY", i)) {
                out.append("yyyy");
                i += 4;
            } else if (fmt.startsWith("YY", i)) {
                out.append("yy");
                i += 2;
            } else if (fmt.startsWith("DD", i)) {
                out.append("dd");
                i += 2;
            } else if (fmt.startsWith("D", i)) {
                out.append("d");
                i += 1;
            } else if (fmt.startsWith("dddd", i)) {
                out.append("EEEE");
                i += 4;
            } else if (fmt.startsWith("ddd", i)) {
                out.append("EEE");
                i += 3;
            } else {
                out.append(fmt.charAt(i));
                i += 1;
            }
        }
        return out.toString();
    }
}
