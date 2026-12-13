package io.github.nicodemo2024.notiziario;

import android.content.Context;
import android.content.SharedPreferences;

/** Scelte di ogni widget: sezione e ambito (tutte, Italia, mondo). */
final class Prefs {
    private Prefs() {}

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences("widget", Context.MODE_PRIVATE);
    }

    static String section(Context c, int id) {
        return sp(c).getString("sec_" + id, "home");
    }

    static String sectionName(Context c, int id) {
        return sp(c).getString("name_" + id, "Prima pagina");
    }

    static String scope(Context c, int id) {
        return sp(c).getString("scope_" + id, "");
    }

    static long dataTime(Context c, int id) {
        return sp(c).getLong("time_" + id, 0);
    }

    static void save(Context c, int id, String section, String name, String scope) {
        sp(c).edit().putString("sec_" + id, section).putString("name_" + id, name)
                .putString("scope_" + id, scope).apply();
    }

    static void setDataTime(Context c, int id, long ts) {
        sp(c).edit().putLong("time_" + id, ts).apply();
    }

    static void remove(Context c, int id) {
        sp(c).edit().remove("sec_" + id).remove("name_" + id).remove("scope_" + id)
                .remove("time_" + id).apply();
    }
}
