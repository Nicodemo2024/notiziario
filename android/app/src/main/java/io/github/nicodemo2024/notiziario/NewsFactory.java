package io.github.nicodemo2024.notiziario;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.HttpResponseCache;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/** Righe del mosaico: scarica le notizie (su un thread di sistema, non su quello dell'interfaccia). */
final class NewsFactory implements RemoteViewsService.RemoteViewsFactory {
    /** Id delle tre schede di una riga: scheda, velo, foto, titolo, sintesi, quadratino, fonte. */
    private static final int[][] SLOTS = {
            {R.id.a_card, R.id.a_tint, R.id.a_photo, R.id.a_head, R.id.a_sum, R.id.a_dot, R.id.a_meta},
            {R.id.b_card, R.id.b_tint, R.id.b_photo, R.id.b_head, R.id.b_sum, R.id.b_dot, R.id.b_meta},
            {R.id.c_card, R.id.c_tint, R.id.c_photo, R.id.c_head, R.id.c_sum, R.id.c_dot, R.id.c_meta}};

    private final Context ctx;
    private final int widgetId;
    private volatile List<Mosaic.Row> rows = new ArrayList<>();
    private volatile Map<String, Bitmap> photos = new HashMap<>();
    private volatile int widthDp = 340;
    private volatile int heightDp = 300;

    NewsFactory(Context ctx, int widgetId) {
        this.ctx = ctx;
        this.widgetId = widgetId;
    }

    @Override
    public void onCreate() {
        try {
            // Le foto già viste non si riscaricano a ogni aggiornamento
            if (HttpResponseCache.getInstalled() == null) {
                HttpResponseCache.install(new File(ctx.getCacheDir(), "foto"), 24 << 20);
            }
        } catch (IOException ignored) {
            // senza questa memoria si riscaricano e basta
        }
    }

    @Override
    public void onDataSetChanged() {
        // Di solito i dati li ha appena scaricati NewsWidget
        JSONObject root = NewsData.load(ctx, 45 * 60 * 1000L);
        List<NewsData.Item> list = NewsData.items(root, Prefs.section(ctx, widgetId), Prefs.scope(ctx, widgetId));

        Map<String, Bitmap> old = photos;
        Map<String, Bitmap> next = new HashMap<>();
        Map<String, Future<Bitmap>> jobs = new HashMap<>();
        ExecutorService pool = Executors.newFixedThreadPool(6);
        for (NewsData.Item it : list) {
            if (it.img == null || next.containsKey(it.img) || jobs.containsKey(it.img)) continue;
            Bitmap b = old.get(it.img);
            if (b != null) next.put(it.img, b);
            else {
                final String url = it.img;
                jobs.put(url, pool.submit(() -> NewsData.photo(url)));
            }
        }
        pool.shutdown();
        try {
            pool.awaitTermination(12, TimeUnit.SECONDS);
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
                // foto non disponibile: la notizia va fra quelle senza foto
            }
        }
        for (NewsData.Item it : list) it.photo = it.img == null ? null : next.get(it.img);
        photos = next;
        readSize();
        rows = Mosaic.build(list, Mosaic.columns(widthDp), heightDp >= 560);
    }

    /** Misure del widget: la Home dà quelle in verticale (min × max) e in orizzontale (max × min). */
    private void readSize() {
        Bundle o = AppWidgetManager.getInstance(ctx).getAppWidgetOptions(widgetId);
        boolean land = ctx.getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        int w = o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH : AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        int h = o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT : AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        widthDp = w > 0 ? w : 340;
        heightDp = h > 0 ? h : 300;
    }

    @Override
    public void onDestroy() {
        rows = new ArrayList<>();
        photos = new HashMap<>();
    }

    @Override
    public int getCount() {
        return rows.size();
    }

    @Override
    public RemoteViews getViewAt(int position) {
        List<Mosaic.Row> list = rows;
        if (position >= list.size()) return new RemoteViews(ctx.getPackageName(), R.layout.row_one);
        Mosaic.Row row = list.get(position);
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), row.layout);
        for (int i = 0; i < row.items.size(); i++) fill(rv, SLOTS[i], row.items.get(i), row, i);
        return rv;
    }

    private void fill(RemoteViews rv, int[] id, NewsData.Item it, Mosaic.Row row, int slot) {
        boolean lead = slot == 0 && row.lead();
        // accanto alla scheda grande due schede con foto la allungherebbero troppo: si tengono basse
        boolean slim = slot > 0 && row.lead() && it.photo != null;
        rv.setTextViewText(id[3], it.title);
        rv.setTextViewText(id[4], it.summary);
        rv.setViewVisibility(id[4], it.summary.isEmpty() || slim ? View.GONE : View.VISIBLE);
        rv.setInt(id[3], "setMaxLines", lead ? 4 : slim ? 3 : 5);
        rv.setInt(id[5], "setColorFilter", it.color);
        rv.setTextViewText(id[6], meta(it));

        if (it.photo != null && heightDp >= 190) { // in un widget bassissimo la foto coprirebbe il titolo
            int cols = Mosaic.columns(widthDp);
            int span = !lead ? 1 : row.items.size() == 1 ? cols : 2;
            float w = (widthDp - 10f) / cols * span - 8;
            // la foto lascia sempre posto al titolo, anche nei widget bassi
            float h = Math.max(72, Math.min(w * (lead ? 0.54f : 0.62f), (heightDp - 60) * (lead ? 0.6f : 0.5f)));
            if (slim) h = Math.min(h, 84);
            rv.setImageViewBitmap(id[2], crop(it.photo, w, h));
            rv.setViewVisibility(id[2], View.VISIBLE);
            rv.setViewVisibility(id[1], View.GONE);
        } else {
            rv.setViewVisibility(id[2], View.GONE);
            rv.setInt(id[1], "setColorFilter", it.color);
            rv.setViewVisibility(id[1], View.VISIBLE);
        }

        Intent fill = new Intent();
        fill.setData(Uri.parse(it.url));
        rv.setOnClickFillInIntent(id[0], fill);
    }

    /** Ritaglio per una scheda di w × h dp, con al massimo 720 pixel di larghezza per non pesare sulla Home. */
    private Bitmap crop(Bitmap src, float w, float h) {
        float density = ctx.getResources().getDisplayMetrics().density;
        float px = Math.min(density, 720 / w);
        Bitmap out = NewsData.crop(src, Math.round(w * px), Math.round(h * px));
        out.setDensity(Math.round(px * DisplayMetrics.DENSITY_DEFAULT));
        return out;
    }

    private static String meta(NewsData.Item it) {
        StringBuilder m = new StringBuilder(it.outlet);
        String ago = NewsData.ago(it.ts);
        if (!ago.isEmpty()) m.append(m.length() > 0 ? ", " : "").append(ago);
        if (it.outlets > 1) m.append(", ").append(it.outlets).append(" testate");
        return m.toString();
    }

    @Override
    public RemoteViews getLoadingView() {
        return null;
    }

    @Override
    public int getViewTypeCount() {
        return Mosaic.LAYOUTS.length;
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
