package app.bedrock;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/** Manual SAF folder export & import for an app-private vault (zero storage permissions needed). */
@CapacitorPlugin(name = "VaultTransfer")
public class VaultTransferPlugin extends Plugin {

    private static final Pattern VAULT_ID = Pattern.compile("^[\\w-]{1,64}$");
    private static final Pattern SEGMENT_OK = Pattern.compile("^(?!\\.)[^/\\\\:*?\"<>|\\x00]{1,100}$");
    private static final Pattern OBSIDIAN_CONFIG = Pattern.compile(
        "^(app|appearance|hotkeys|daily-notes|templates|zk-prefixer|bookmarks|core-plugins|graph|community-plugins)\\.json$"
    );
    private static final long MAX_BYTES = 50L * 1024L * 1024L;
    private static final int MAX_DEPTH = 24;

    private static final Set<String> EXECUTABLE = new HashSet<>(Arrays.asList(
        "exe", "msi", "bat", "cmd", "com", "ps1", "vbs", "vbe", "js", "jse", "mjs", "cjs",
        "wsf", "wsh", "scr", "pif", "sh", "bash", "zsh", "command", "app", "dmg", "pkg",
        "dll", "so", "dylib", "reg", "lnk", "url", "inf", "jar", "apk", "aab"
    ));
    private static final Set<String> STANDARD = new HashSet<>(Arrays.asList(
        "md", "canvas", "base",
        "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif",
        "pdf", "mp3", "wav", "ogg", "m4a", "flac", "webm", "mp4", "mov", "mkv"
    ));

    private final ExecutorService io = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void exportVault(PluginCall call) {
        String vaultId = call.getString("vaultId", "");
        if (!VAULT_ID.matcher(vaultId).matches()) {
            call.reject("Invalid vault id");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        startActivityForResult(call, intent, "onExportPicked");
    }

    @PluginMethod
    public void importVault(PluginCall call) {
        String vaultId = call.getString("vaultId", "");
        if (!VAULT_ID.matcher(vaultId).matches()) {
            call.reject("Invalid vault id");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "onImportPicked");
    }

    @ActivityCallback
    private void onExportPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri treeUri = pickedUri(result);
        if (treeUri == null) {
            call.resolve(resultObj(true, 0, 0, 0, true));
            return;
        }
        String vaultId = call.getString("vaultId", "");
        File root = new File(getContext().getFilesDir(), "vaults/" + vaultId + "/files");
        io.execute(() -> {
            int[] counts = new int[2]; // [exported, skipped]
            try {
                if (root.isDirectory()) {
                    String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                    exportDir(getContext().getContentResolver(), treeUri, rootDocId, root, "", 0, counts);
                }
                call.resolve(resultObj(false, counts[0], 0, counts[1], true));
            } catch (Exception e) {
                call.reject("Export failed: " + e.getMessage());
            }
        });
    }

    @ActivityCallback
    private void onImportPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri treeUri = pickedUri(result);
        if (treeUri == null) {
            call.resolve(resultObj(true, 0, 0, 0, false));
            return;
        }
        String vaultId = call.getString("vaultId", "");
        boolean allTypes = Boolean.TRUE.equals(call.getBoolean("allFileTypes", false));
        File root = new File(getContext().getFilesDir(), "vaults/" + vaultId + "/files");
        io.execute(() -> {
            int[] counts = new int[3]; // [imported, obsidian, skipped]
            try {
                if (!root.exists()) root.mkdirs();
                String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                importDir(getContext().getContentResolver(), treeUri, rootDocId, root, "", allTypes, 0, counts);
                call.resolve(resultObj(false, counts[0], counts[1], counts[2], false));
            } catch (Exception e) {
                call.reject("Import failed: " + e.getMessage());
            }
        });
    }

    private Uri pickedUri(ActivityResult result) {
        if (result == null || result.getResultCode() != Activity.RESULT_OK) return null;
        Intent data = result.getData();
        return data != null ? data.getData() : null;
    }

    private JSObject resultObj(boolean cancelled, int count, int obsidian, int skipped, boolean isExport) {
        JSObject o = new JSObject();
        o.put("cancelled", cancelled);
        o.put(isExport ? "exported" : "imported", count);
        if (!isExport) o.put("obsidian", obsidian);
        o.put("skipped", skipped);
        return o;
    }

    // --- Export helpers ---

    private static class ChildDoc {
        final String docId;
        final boolean isDir;
        ChildDoc(String docId, boolean isDir) {
            this.docId = docId;
            this.isDir = isDir;
        }
    }

    private Map<String, ChildDoc> listChildren(ContentResolver cr, Uri treeUri, String parentDocId) {
        Map<String, ChildDoc> map = new HashMap<>();
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] cols = {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = cr.query(childrenUri, cols, null, null, null)) {
            if (c == null) return map;
            while (c.moveToNext()) {
                String id = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                if (id != null && name != null) {
                    map.put(name, new ChildDoc(id, DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)));
                }
            }
        }
        return map;
    }

    private void exportDir(
        ContentResolver cr,
        Uri treeUri,
        String parentDocId,
        File dir,
        String relPrefix,
        int depth,
        int[] counts
    ) throws IOException {
        if (depth > MAX_DEPTH) return;
        File[] children = dir.listFiles();
        if (children == null || children.length == 0) return;
        Map<String, ChildDoc> existing = listChildren(cr, treeUri, parentDocId);
        Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);

        for (File child : children) {
            String name = child.getName();
            boolean isTopObsidian = relPrefix.isEmpty() && ".obsidian".equals(name) && child.isDirectory();
            if (!isTopObsidian && (name.startsWith(".") || !segmentOk(name))) {
                counts[1]++;
                continue;
            }
            String rel = relPrefix.isEmpty() ? name : relPrefix + "/" + name;
            if (child.isDirectory()) {
                ChildDoc sub = existing.get(name);
                String subDocId = null;
                if (sub != null && sub.isDir) {
                    subDocId = sub.docId;
                } else if (sub == null) {
                    Uri created = DocumentsContract.createDocument(cr, parentUri, DocumentsContract.Document.MIME_TYPE_DIR, name);
                    if (created != null) subDocId = DocumentsContract.getDocumentId(created);
                }
                if (subDocId != null) exportDir(cr, treeUri, subDocId, child, rel, depth + 1, counts);
                else counts[1]++;
            } else {
                if (rel.startsWith(".obsidian/") && !obsidianAllowed(rel.substring(".obsidian/".length()))) {
                    counts[1]++;
                    continue;
                }
                ChildDoc target = existing.get(name);
                Uri targetUri;
                if (target != null && !target.isDir) {
                    targetUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, target.docId);
                } else if (target == null) {
                    // application/octet-stream prevents SAF providers from appending .txt to .md/.canvas/.base/.json
                    targetUri = DocumentsContract.createDocument(cr, parentUri, "application/octet-stream", name);
                } else {
                    counts[1]++;
                    continue;
                }
                if (targetUri == null) {
                    counts[1]++;
                    continue;
                }
                try (InputStream in = new FileInputStream(child); OutputStream out = cr.openOutputStream(targetUri, "wt")) {
                    if (out == null) {
                        counts[1]++;
                        continue;
                    }
                    copyStream(in, out, Long.MAX_VALUE);
                    counts[0]++;
                } catch (Exception e) {
                    counts[1]++;
                }
            }
        }
    }

    // --- Import helpers ---

    private void importDir(
        ContentResolver cr,
        Uri treeUri,
        String parentDocId,
        File vaultRoot,
        String relPrefix,
        boolean allTypes,
        int depth,
        int[] counts
    ) {
        if (depth > MAX_DEPTH) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] cols = {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE
        };
        try (Cursor c = cr.query(childrenUri, cols, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                String id = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.isNull(3) ? -1L : c.getLong(3);
                if (id == null || name == null || name.isEmpty()) continue;

                boolean isDir = DocumentsContract.Document.MIME_TYPE_DIR.equals(mime);
                boolean isTopObsidian = relPrefix.isEmpty() && ".obsidian".equals(name) && isDir;
                if (!isTopObsidian && (name.startsWith(".") || !segmentOk(name))) {
                    counts[2]++;
                    continue;
                }

                String rel = relPrefix.isEmpty() ? name : relPrefix + "/" + name;
                if (isDir) {
                    importDir(cr, treeUri, id, vaultRoot, rel, allTypes, depth + 1, counts);
                    continue;
                }

                boolean isObsidian = rel.startsWith(".obsidian/");
                if (isObsidian) {
                    if (!obsidianAllowed(rel.substring(".obsidian/".length()))) {
                        counts[2]++;
                        continue;
                    }
                } else if (!accepted(name, allTypes)) {
                    counts[2]++;
                    continue;
                }
                if (size > MAX_BYTES) {
                    counts[2]++;
                    continue;
                }

                File dest = new File(vaultRoot, rel);
                File parent = dest.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, id);
                try (InputStream in = cr.openInputStream(docUri); OutputStream out = new FileOutputStream(dest)) {
                    if (in == null || !copyStream(in, out, MAX_BYTES)) {
                        dest.delete();
                        counts[2]++;
                        continue;
                    }
                    if (isObsidian) counts[1]++;
                    else counts[0]++;
                } catch (Exception e) {
                    dest.delete();
                    counts[2]++;
                }
            }
        }
    }

    private boolean copyStream(InputStream in, OutputStream out, long maxBytes) throws IOException {
        byte[] buf = new byte[64 * 1024];
        long total = 0;
        int n;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > maxBytes) return false;
            out.write(buf, 0, n);
        }
        return true;
    }

    private boolean segmentOk(String name) {
        return SEGMENT_OK.matcher(name).matches() && name.trim().equals(name);
    }

    private boolean accepted(String name, boolean allTypes) {
        int dot = name.lastIndexOf('.');
        String ext = dot > 0 ? name.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        if (EXECUTABLE.contains(ext)) return false;
        return allTypes || STANDARD.contains(ext);
    }

    /** Matches app/src/main/obsidianPaths.ts rules so imported .obsidian files stay safe. */
    private boolean obsidianAllowed(String rel) {
        String[] parts = rel.split("/");
        for (String p : parts) if (!segmentOk(p)) return false;
        if (parts.length == 1) return OBSIDIAN_CONFIG.matcher(parts[0]).matches();
        if ("snippets".equals(parts[0]) && parts.length == 2) return parts[1].toLowerCase(Locale.ROOT).endsWith(".css");
        if ("themes".equals(parts[0]) && parts.length == 3) {
            return "theme.css".equals(parts[2]) || "manifest.json".equals(parts[2]);
        }
        if ("plugins".equals(parts[0]) && parts.length == 3) {
            return "manifest.json".equals(parts[2]) || "main.js".equals(parts[2])
                || "styles.css".equals(parts[2]) || "data.json".equals(parts[2]);
        }
        return false;
    }
}
