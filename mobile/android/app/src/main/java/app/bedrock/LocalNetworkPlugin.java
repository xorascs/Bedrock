package app.bedrock;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/** Android 17+ asks the person before an app reaches the home network: a self-hosted sync server there needs it.
 *  Capacitor's built-in checkPermissions / requestPermissions do the rest (mobile/src/net.ts calls them). */
@CapacitorPlugin(name = "LocalNetwork", permissions = @Permission(alias = "localNetwork", strings = { "android.permission.ACCESS_LOCAL_NETWORK" }))
public class LocalNetworkPlugin extends Plugin {}
