package app.bedrock;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.UUID;

/** Receives Android ACTION_SEND / ACTION_SEND_MULTIPLE shares (text, URLs, images, PDFs) for the renderer. */
@CapacitorPlugin(name = "ShareIntent")
public class ShareIntentPlugin extends Plugin {

    private static final String EXTRA_CONSUMED = "app.bedrock.SHARE_CONSUMED";
    private static final long MAX_BYTES = 50L * 1024L * 1024L;
    private JSObject pending;

    @Override
    public void load() {
        super.load();
        if (getActivity() != null) processIntent(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        processIntent(intent);
    }

    @PluginMethod
    public void takePending(PluginCall call) {
        JSObject out = new JSObject();
        synchronized (this) {
            out.put("share", pending != null ? pending : JSObject.NULL);
            pending = null;
        }
        call.resolve(out);
    }

    @PluginMethod
    public void clearCache(PluginCall call) {
        File dir = new File(getContext().getCacheDir(), "shared");
        if (dir.isDirectory()) {
            File[] children = dir.listFiles();
            if (children != null) {
                for (File f : children) f.delete();
            }
        }
        call.resolve();
    }

    private void processIntent(Intent intent) {
        if (intent == null || intent.getBooleanExtra(EXTRA_CONSUMED, false)) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        intent.putExtra(EXTRA_CONSUMED, true);

        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        Set<Uri> uris = collectUris(intent, action);

        JSArray files = new JSArray();
        for (Uri uri : uris) {
            JSObject copied = copyToCache(uri, intent.getType());
            if (copied != null) files.put(copied);
        }

        boolean hasText = (text != null && !text.trim().isEmpty()) || (subject != null && !subject.trim().isEmpty());
        if (!hasText && files.length() == 0) return;

        JSObject payload = new JSObject();
        if (subject != null && !subject.trim().isEmpty()) payload.put("subject", subject);
        if (text != null && !text.trim().isEmpty()) payload.put("text", text);
        payload.put("files", files);

        synchronized (this) {
            pending = payload;
        }
        if (hasListeners("shareReceived")) {
            synchronized (this) {
                pending = null;
            }
            notifyListeners("shareReceived", payload);
        }
    }

    private Set<Uri> collectUris(Intent intent, String action) {
        Set<Uri> out = new LinkedHashSet<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = getParcelableExtraCompat(intent, Intent.EXTRA_STREAM);
            if (u != null) out.add(u);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = getParcelableArrayListExtraCompat(intent, Intent.EXTRA_STREAM);
            if (list != null) {
                for (Uri u : list) if (u != null) out.add(u);
            }
        }
        if (out.isEmpty() && intent.getClipData() != null) {
            ClipData clip = intent.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) out.add(u);
            }
        }
        return out;
    }

    @SuppressWarnings("deprecation")
    private Uri getParcelableExtraCompat(Intent intent, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(key, Uri.class);
        }
        return intent.getParcelableExtra(key);
    }

    @SuppressWarnings("deprecation")
    private ArrayList<Uri> getParcelableArrayListExtraCompat(Intent intent, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableArrayListExtra(key, Uri.class);
        }
        return intent.getParcelableArrayListExtra(key);
    }

    private JSObject copyToCache(Uri uri, String fallbackMime) {
        ContentResolver cr = getContext().getContentResolver();
        String mime = cr.getType(uri);
        if (mime == null || mime.isEmpty()) mime = fallbackMime != null ? fallbackMime : "application/octet-stream";

        String name = queryDisplayName(cr, uri);
        if (name == null || name.trim().isEmpty()) {
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            name = "shared-" + System.currentTimeMillis() + (ext != null ? "." + ext : "");
        }
        String safeName = name.replaceAll("[\\\\/:*?\"<>|#^\\[\\]\\r\\n]", "-").replaceAll("^\\.+", "");
        if (safeName.isEmpty()) safeName = "shared";

        File dir = new File(getContext().getCacheDir(), "shared");
        if (!dir.exists()) dir.mkdirs();
        File outFile = new File(dir, UUID.randomUUID().toString().substring(0, 8) + "_" + safeName);

        long total = 0;
        try (InputStream in = cr.openInputStream(uri); FileOutputStream out = new FileOutputStream(outFile)) {
            if (in == null) {
                outFile.delete();
                return null;
            }
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > MAX_BYTES) {
                    outFile.delete();
                    return null;
                }
                out.write(buf, 0, n);
            }
        } catch (Exception e) {
            outFile.delete();
            return null;
        }

        JSObject item = new JSObject();
        item.put("name", safeName);
        item.put("mimeType", mime);
        item.put("uri", Uri.fromFile(outFile).toString());
        item.put("size", total);
        return item;
    }

    private String queryDisplayName(ContentResolver cr, Uri uri) {
        if ("file".equals(uri.getScheme())) return uri.getLastPathSegment();
        try (Cursor c = cr.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) {}
        return null;
    }
}
