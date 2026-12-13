package io.github.nicodemo2024.notiziario;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/** Righe dell'elenco: scarica le notizie (su un thread di sistema, non su quello dell'interfaccia). */
final class NewsFactory implements RemoteViewsService.RemoteViewsFactory {
    /** Messo a true dal tasto Aggiorna: il prossimo caricamento ignora la copia salvata. */
    static volatile boolean forceNext;

    private final Context ctx;
    private final int widgetId;
    private volatile List<NewsData.Item> items = new ArrayList<>();
    private volatile Map<String, Bitmap> thumbs = new HashMap<>();

    NewsFactory(Context ctx, int widgetId) {
        this.ctx = ctx;
        this.widgetId = widgetId;
    }

    @Override
    public void onCreate() {}

    @Override
    public void onDataSetChanged() {
        long maxAge = forceNext ? 0 : 5 * 60 * 1000L;
        forceNext = false;
        JSONObject root = NewsData.load(ctx, maxAge);
        List<NewsData.Item> list = NewsData.items(root, Prefs.section(ctx, widgetId), Prefs.scope(ctx, widgetId));

        int size = Math.min(170, Math.round(58 * ctx.getResources().getDisplayMetrics().density));
        Map<String, Bitmap> old = thumbs;
        Map<String, Bitmap> next = new HashMap<>();
        Map<String, Future<Bitmap>> jobs = new HashMap<>();
        ExecutorService pool = Executors.newFixedThreadPool(4);
        for (NewsData.Item it : list) {
            if (it.img == null || next.containsKey(it.img) || jobs.containsKey(it.img)) continue;
            Bitmap b = old.get(it.img);
            if (b != null) next.put(it.img, b);
            else {
                final String url = it.img;
                jobs.put(url, pool.submit(() -> NewsData.thumb(url, size)));
            }
        }
        pool.shutdown();
        try {
            pool.awaitTermination(20, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        pool.shutdownNow();
        for (Map.Entry<String, Future<Bitmap>> e : jobs.entrySet()) {
            Future<Bitmap> f = e.getValue();
            if (!f.isDone()) continue;
            try {
                Bitmap b = f.get();
                if (b != null) next.put(e.getKey(), b);
            } catch (Exception ignored) {
                // miniatura non disponibile: la riga resta senza immagine
            }
        }
        thumbs = next;
        items = list;

        // Intestazione (ora dei dati) e testo quando l'elenco è vuoto
        if (root != null) Prefs.setDataTime(ctx, widgetId, root.optLong("generated"));
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget);
        rv.setTextViewText(R.id.section, NewsWidget.header(ctx, widgetId));
        rv.setTextViewText(R.id.empty, root == null
                ? "Nessuna connessione: le notizie arrivano appena torna la rete."
                : "Nessuna notizia in questa sezione. Tocca il nome della sezione per sceglierne un'altra.");
        AppWidgetManager.getInstance(ctx).partiallyUpdateAppWidget(widgetId, rv);
    }

    @Override
    public void onDestroy() {
        items = new ArrayList<>();
        thumbs = new HashMap<>();
    }

    @Override
    public int getCount() {
        return items.size();
    }

    @Override
    public RemoteViews getViewAt(int position) {
        List<NewsData.Item> list = items;
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget_item);
        if (position >= list.size()) return rv;
        NewsData.Item it = list.get(position);
        rv.setTextViewText(R.id.headline, it.title);
        StringBuilder meta = new StringBuilder();
        if (!it.outlet.isEmpty()) meta.append(it.outlet);
        String ago = NewsData.ago(it.ts);
        if (!ago.isEmpty()) meta.append(meta.length() > 0 ? "  ·  " : "").append(ago);
        if (it.outlets > 1) meta.append("  ·  ").append(it.outlets).append(" testate");
        rv.setTextViewText(R.id.meta, meta.toString());
        rv.setInt(R.id.bar, "setBackgroundColor", it.color);
        Bitmap b = it.img == null ? null : thumbs.get(it.img);
        if (b != null) {
            rv.setImageViewBitmap(R.id.thumb, b);
            rv.setViewVisibility(R.id.thumb, View.VISIBLE);
        } else {
            rv.setViewVisibility(R.id.thumb, View.GONE);
        }
        Intent fill = new Intent();
        fill.setData(Uri.parse(it.url));
        rv.setOnClickFillInIntent(R.id.item, fill);
        return rv;
    }

    @Override
    public RemoteViews getLoadingView() {
        return null;
    }

    @Override
    public int getViewTypeCount() {
        return 1;
    }

    @Override
    public long getItemId(int position) {
        return position;
    }

    @Override
    public boolean hasStableIds() {
        return false;
    }
}
