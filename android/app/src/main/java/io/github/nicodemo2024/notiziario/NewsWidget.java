package io.github.nicodemo2024.notiziario;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.widget.RemoteViews;

import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Il widget: intestazione con sezione e ora, poi il mosaico delle notizie (NewsFactory). */
public class NewsWidget extends AppWidgetProvider {
    static final String ACTION_REFRESH = "io.github.nicodemo2024.notiziario.REFRESH";

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        refresh(ctx, ids, 5 * 60 * 1000L);
    }

    /**
     * Scarica le notizie, poi disegna intestazione e mosaico. In quest'ordine: sugli Android recenti
     * un'intestazione aggiornata durante il caricamento verrebbe coperta da quella di prima.
     */
    private void refresh(Context ctx, int[] ids, long maxAgeMs) {
        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                JSONObject root = NewsData.load(ctx, maxAgeMs);
                AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
                for (int id : ids) render(ctx, mgr, id, root);
                mgr.notifyAppWidgetViewDataChanged(ids, R.id.list);
            } finally {
                pending.finish();
            }
        }).start();
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        super.onReceive(ctx, intent);
        if (ACTION_REFRESH.equals(intent.getAction())) {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            refresh(ctx, mgr.getAppWidgetIds(new ComponentName(ctx, NewsWidget.class)), 0);
        }
    }

    /** Widget allargato, ristretto o telefono aperto: il mosaico cambia numero di colonne. */
    @Override
    public void onAppWidgetOptionsChanged(Context ctx, AppWidgetManager mgr, int id, Bundle options) {
        // Non basta segnalare che i dati sono cambiati: la Home terrebbe le schede con le misure di prima
        refresh(ctx, new int[]{id}, 45 * 60 * 1000L);
    }

    @Override
    public void onDeleted(Context ctx, int[] ids) {
        for (int id : ids) Prefs.remove(ctx, id);
    }

    private static String header(Context ctx, int id, JSONObject root) {
        StringBuilder h = new StringBuilder(Prefs.sectionName(ctx, id));
        String scope = Prefs.scope(ctx, id);
        if ("n".equals(scope)) h.append(", Italia");
        else if ("i".equals(scope)) h.append(", mondo");
        long t = root == null ? 0 : root.optLong("generated");
        if (t > 0) {
            h.append(", ore ").append(new SimpleDateFormat("HH:mm", Locale.ITALY).format(new Date(t * 1000)));
        }
        return h.toString();
    }

    static void render(Context ctx, AppWidgetManager mgr, int id, JSONObject root) {
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget);

        Intent svc = new Intent(ctx, NewsWidgetService.class);
        svc.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id);
        svc.setData(Uri.parse(svc.toUri(Intent.URI_INTENT_SCHEME)));
        rv.setRemoteAdapter(R.id.list, svc);
        rv.setEmptyView(R.id.list, R.id.empty);
        rv.setTextViewText(R.id.section, header(ctx, id, root));
        rv.setTextViewText(R.id.empty, root == null
                ? "Nessuna connessione: le notizie arrivano appena torna la rete."
                : NewsData.items(root, Prefs.section(ctx, id), Prefs.scope(ctx, id)).isEmpty()
                ? "Nessuna notizia in questa sezione. Tocca il nome della sezione per sceglierne un'altra."
                : ctx.getString(R.string.loading));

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
