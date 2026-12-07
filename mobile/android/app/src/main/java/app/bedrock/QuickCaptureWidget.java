package app.bedrock;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;

/** Android home-screen widget for instant Quick Capture into Inbox or Daily Note, plus quick Search launch. */
public class QuickCaptureWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            appWidgetManager.updateAppWidget(id, buildViews(context));
        }
    }

    static void updateAll(Context context) {
        Context app = context.getApplicationContext();
        AppWidgetManager mgr = AppWidgetManager.getInstance(app);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(app, QuickCaptureWidget.class));
        if (ids != null && ids.length > 0) {
            RemoteViews views = buildViews(app);
            for (int id : ids) mgr.updateAppWidget(id, views);
        }
    }

    private static RemoteViews buildViews(Context ctx) {
        RemoteViews views = new RemoteViews(ctx.getPackageName(), R.layout.widget_quick_capture);
        int pending = QuickCaptureStore.pendingCount(ctx);
        String status = pending > 0 ? "В очереди: " + pending : ctx.getString(R.string.qc_status_ready);
        views.setTextViewText(R.id.widget_status, status);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

        Intent inboxIntent = new Intent(ctx, QuickCaptureActivity.class);
        inboxIntent.setAction("app.bedrock.ACTION_QUICK_CAPTURE");
        inboxIntent.putExtra(QuickCaptureActivity.EXTRA_TARGET, "inbox");
        inboxIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        views.setOnClickPendingIntent(R.id.widget_capture_inbox, PendingIntent.getActivity(ctx, 101, inboxIntent, flags));

        Intent dailyIntent = new Intent(ctx, QuickCaptureActivity.class);
        dailyIntent.setAction("app.bedrock.ACTION_QUICK_CAPTURE");
        dailyIntent.putExtra(QuickCaptureActivity.EXTRA_TARGET, "daily");
        dailyIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        views.setOnClickPendingIntent(R.id.widget_btn_daily, PendingIntent.getActivity(ctx, 102, dailyIntent, flags));

        Intent searchIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("bedrock://search"), ctx, MainActivity.class);
        searchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        views.setOnClickPendingIntent(R.id.widget_btn_search, PendingIntent.getActivity(ctx, 103, searchIntent, flags));

        return views;
    }
}
