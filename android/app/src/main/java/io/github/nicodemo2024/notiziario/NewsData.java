package io.github.nicodemo2024.notiziario;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Scarica e legge data/widget.json, il riassunto delle notizie che il sito pubblica per il widget. */
final class NewsData {
    static final String SITE = "https://nicodemo2024.github.io/notiziario/";
    private static final String DATA_URL = SITE + "data/widget.json";
    private static final String CACHE = "widget.json";
    private static final String UA = "Notiziario-widget (Android)";

    private NewsData() {}

    static final class Section {
        final String id;
        final String name;
        final boolean custom;

        Section(String id, String name, boolean custom) {
            this.id = id;
            this.name = name;
            this.custom = custom;
        }

        @Override
        public String toString() {
            return custom ? name + "  (tema personale)" : name;
        }
    }

    static final class Item {
        String title;
        String url;
        String outlet;
        String img;
        String summary;
        Bitmap photo;
        long ts;
        boolean world;
        int color;
        int outlets;
        int rank;
    }

    /**
     * Dati delle notizie: dalla rete se l'ultima copia è più vecchia di maxAgeMs,
     * altrimenti (o se manca la rete) dall'ultima copia salvata. Null se non c'è nulla.
     */
    static synchronized JSONObject load(Context ctx, long maxAgeMs) {
        File cache = new File(ctx.getFilesDir(), CACHE);
        String txt = null;
        if (!cache.exists() || System.currentTimeMillis() - cache.lastModified() > maxAgeMs) {
            try {
                String fresh = new String(get(DATA_URL, 3 << 20, false), StandardCharsets.UTF_8);
                new JSONObject(fresh); // si salva solo un file valido
                File tmp = new File(ctx.getFilesDir(), CACHE + ".tmp");
                try (FileOutputStream out = new FileOutputStream(tmp)) {
                    out.write(fresh.getBytes(StandardCharsets.UTF_8));
                }
                if (!tmp.renameTo(cache)) {
                    cache.delete();
                    tmp.renameTo(cache);
                }
                txt = fresh;
            } catch (Exception ignored) {
                // niente rete: si usa la copia salvata
            }
        }
        if (txt == null && cache.exists()) {
            try (FileInputStream in = new FileInputStream(cache)) {
                txt = new String(readAll(in, 3 << 20), StandardCharsets.UTF_8);
            } catch (IOException ignored) {
                return null;
            }
        }
        if (txt == null) return null;
        try {
            return new JSONObject(txt);
        } catch (Exception e) {
            return null;
        }
    }

    static List<Section> sections(JSONObject root) {
        List<Section> out = new ArrayList<>();
        JSONArray arr = root == null ? null : root.optJSONArray("sections");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject s = arr.optJSONObject(i);
                if (s != null) out.add(new Section(s.optString("id"), s.optString("name"), s.optBoolean("custom")));
            }
        }
        if (out.isEmpty()) out.add(new Section("home", "Prima pagina", false));
        return out;
    }

    /** Notizie di una sezione; scope: "" tutte, "n" Italia, "i" mondo. */
    static List<Item> items(JSONObject root, String sectionId, String scope) {
        List<Item> out = new ArrayList<>();
        JSONArray arr = root == null ? null : root.optJSONArray("sections");
        if (arr == null || arr.length() == 0) return out;
        JSONObject sec = arr.optJSONObject(0);
        for (int i = 0; i < arr.length(); i++) {
            JSONObject s = arr.optJSONObject(i);
            if (s != null && sectionId.equals(s.optString("id"))) {
                sec = s;
                break;
            }
        }
        JSONArray its = sec == null ? null : sec.optJSONArray("items");
        if (its == null) return out;
        for (int i = 0; i < its.length(); i++) {
            JSONObject o = its.optJSONObject(i);
            if (o == null) continue;
            String s = o.optString("s", "n");
            if (!scope.isEmpty() && !scope.equals(s)) continue;
            Item it = new Item();
            it.title = o.optString("t");
            it.url = o.optString("u");
            it.outlet = o.optString("o");
            // la BBC propone la foto piccola: la stessa esiste più larga
            it.img = o.has("img") ? o.optString("img").replace("bbci.co.uk/ace/standard/240/", "bbci.co.uk/ace/standard/640/") : null;
            it.summary = o.optString("d");
            it.ts = o.optLong("ts");
            it.world = "i".equals(s);
            it.outlets = o.optInt("n");
            try {
                it.color = Color.parseColor(o.optString("c", "#475569"));
            } catch (IllegalArgumentException e) {
                it.color = 0xFF475569;
            }
            if (!it.title.isEmpty() && it.url.startsWith("http")) {
                it.rank = out.size();
                out.add(it);
            }
        }
        return out;
    }

    static String ago(long ts) {
        if (ts <= 0) return "";
        long s = System.currentTimeMillis() / 1000 - ts;
        if (s < 60) return "adesso";
        if (s < 3600) return (s / 60) + " min fa";
        if (s < 7200) return "1 ora fa";
        if (s < 86400) return (s / 3600) + " ore fa";
        if (s < 2 * 86400) return "ieri";
        return (s / 86400) + " giorni fa";
    }

    /** Foto di una notizia, larga al massimo 720 pixel. Null se non si scarica. */
    static Bitmap photo(String url) {
        try {
            byte[] data = get(url, 6 << 20, true);
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, o);
            if (o.outWidth < 60 || o.outHeight < 40) return null; // pixel di tracciamento, icone
            int sample = 1;
            while (o.outWidth / (sample * 2) >= 720) sample *= 2;
            BitmapFactory.Options o2 = new BitmapFactory.Options();
            o2.inSampleSize = sample;
            Bitmap src = BitmapFactory.decodeByteArray(data, 0, data.length, o2);
            if (src == null || src.getWidth() <= 720) return src;
            return crop(src, 720, Math.round(720f * src.getHeight() / src.getWidth()));
        } catch (Exception | OutOfMemoryError e) {
            return null;
        }
    }

    /** Riempie w × h pixel; se taglia in altezza tiene di più la parte alta, dove stanno i volti. */
    static Bitmap crop(Bitmap src, int w, int h) {
        Bitmap out = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565);
        float scale = Math.max(w / (float) src.getWidth(), h / (float) src.getHeight());
        Matrix m = new Matrix();
        m.setScale(scale, scale);
        m.postTranslate((w - src.getWidth() * scale) / 2f, (h - src.getHeight() * scale) * 0.2f);
        Canvas c = new Canvas(out);
        c.drawColor(Color.WHITE); // sfondo delle immagini trasparenti
        c.drawBitmap(src, m, new Paint(Paint.FILTER_BITMAP_FLAG));
        return out;
    }
    private static byte[] get(String url, int max, boolean cached) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(12000);
        c.setReadTimeout(20000);
        c.setUseCaches(cached);
        c.setRequestProperty("User-Agent", UA);
        try {
            int code = c.getResponseCode();
            if (code != 200) throw new IOException("HTTP " + code);
            try (InputStream in = c.getInputStream()) {
                return readAll(in, max);
            }
        } finally {
            c.disconnect();
        }
    }

    private static byte[] readAll(InputStream in, int max) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        int n;
        while ((n = in.read(b)) > 0) {
            buf.write(b, 0, n);
            if (buf.size() > max) throw new IOException("file troppo grande");
        }
        return buf.toByteArray();
    }
}
