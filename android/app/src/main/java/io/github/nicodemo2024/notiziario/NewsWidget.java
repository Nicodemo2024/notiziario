package io.github.nicodemo2024.notiziario;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Il widget: intestazione con sezione e ora, poi l'elenco delle notizie (NewsFactory). */
public class NewsWidget extends AppWidgetProvider {
    static final String ACTION_REFRESH = "io.github.nicodemo2024.notiziario.REFRESH";

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        for (int id : ids) render(ctx, mgr, id);
        mgr.notifyAppWidgetViewDataChanged(ids, R.id.list);
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        super.onReceive(ctx, intent);
        if (ACTION_REFRESH.equals(intent.getAction())) {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, NewsWidget.class));
            NewsFactory.forceNext = true;
            mgr.notifyAppWidgetViewDataChanged(ids, R.id.list);
        }
    }

    @Override
    public void onDeleted(Context ctx, int[] ids) {
        for (int id : ids) Prefs.remove(ctx, id);
    }

    static String header(Context ctx, int id) {
        StringBuilder h = new StringBuilder(Prefs.sectionName(ctx, id));
        String scope = Prefs.scope(ctx, id);
        if ("n".equals(scope)) h.append(", Italia");
        else if ("i".equals(scope)) h.append(", mondo");
        long t = Prefs.dataTime(ctx, id);
        if (t > 0) {
            h.append("  ·  ").append(new SimpleDateFormat("HH:mm", Locale.ITALY).format(new Date(t * 1000)));
        }
        return h.toString();
    }

    static void render(Context ctx, AppWidgetManager mgr, int id) {
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget);

        Intent svc = new Intent(ctx, NewsWidgetService.class);
        svc.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id);
        svc.setData(Uri.parse(svc.toUri(Intent.URI_INTENT_SCHEME)));
        rv.setRemoteAdapter(R.id.list, svc);
        rv.setEmptyView(R.id.list, R.id.empty);
        rv.setTextViewText(R.id.section, header(ctx, id));

        int mutable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        // Tocco su una notizia: OpenActivity apre l'indirizzo che ogni riga aggiunge
        Intent open = new Intent(ctx, OpenActivity.class);
        rv.setPendingIntentTemplate(R.id.list, PendingIntent.getActivity(ctx, 1000 + id, open,
                PendingIntent.FLAG_UPDATE_CURRENT | mutable));

        Intent refresh = new Intent(ctx, NewsWidget.class).setAction(ACTION_REFRESH);
        rv.setOnClickPendingIntent(R.id.refresh, PendingIntent.getBroadcast(ctx, 0, refresh,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));

        Intent site = new Intent(Intent.ACTION_VIEW, Uri.parse(NewsData.SITE));
        rv.setOnClickPendingIntent(R.id.title, PendingIntent.getActivity(ctx, 0, site,
                PendingIntent.FLAG_IMMUTABLE));

        Intent cfg = new Intent(ctx, ConfigActivity.class)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                .setData(Uri.parse("notiziario://widget/" + id));
        rv.setOnClickPendingIntent(R.id.section, PendingIntent.getActivity(ctx, id, cfg,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));

        mgr.updateAppWidget(id, rv);
    }
}
