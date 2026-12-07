package app.bedrock;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;

/** Capacitor bridge for Quick Capture pending items and WorkManager background sync settings/status. */
@CapacitorPlugin(name = "QuickCapture")
public class QuickCapturePlugin extends Plugin {

    @PluginMethod
    public void takePending(PluginCall call) {
        List<QuickCaptureStore.Item> items = QuickCaptureStore.takeAllPending(getContext());
        JSArray arr = new JSArray();
        for (QuickCaptureStore.Item it : items) {
            JSObject obj = new JSObject();
            obj.put("id", it.id);
            obj.put("text", it.text);
            obj.put("target", it.target);
            obj.put("createdAt", it.createdAt);
            arr.put(obj);
        }
        JSObject out = new JSObject();
        out.put("items", arr);
        call.resolve(out);
    }

    @PluginMethod
    public void configureSync(PluginCall call) {
        QuickCaptureStore.SyncConfig cfg = QuickCaptureStore.saveSyncConfig(
            getContext(),
            call.getString("localVaultId"),
            call.getString("serverUrl"),
            call.getString("vaultId"),
            call.getString("userName"),
            call.getString("inboxPath"),
            call.getString("dailyFolder"),
            call.getString("dailyFormat"),
            call.getInt("intervalMinutes"),
            call.getBoolean("wifiOnly")
        );
        call.resolve(toJs(cfg));
    }

    @PluginMethod
    public void getSyncStatus(PluginCall call) {
        call.resolve(toJs(QuickCaptureStore.getSyncConfig(getContext())));
    }

    @PluginMethod
    public void syncNow(PluginCall call) {
        QuickCaptureStore.enqueueImmediate(getContext());
        call.resolve();
    }

    private JSObject toJs(QuickCaptureStore.SyncConfig cfg) {
        JSObject out = new JSObject();
        out.put("intervalMinutes", cfg.intervalMinutes);
        out.put("wifiOnly", cfg.wifiOnly);
        out.put("inboxPath", cfg.inboxPath);
        out.put("pending", QuickCaptureStore.pendingCount(getContext()));
        out.put("lastSyncAt", cfg.lastSyncAt);
        out.put("lastSyncStatus", cfg.lastSyncStatus);
        return out;
    }
}
