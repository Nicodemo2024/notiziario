package io.github.nicodemo2024.notiziario;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.util.TypedValue;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Schermata dell'app: spiega il widget e lo aggiunge alla Home. */
public class MainActivity extends Activity {
    private TextView note;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(24), dp(28), dp(24), dp(24));

        ImageView icon = new ImageView(this);
        icon.setImageResource(R.mipmap.ic_launcher);
        col.addView(icon, new LinearLayout.LayoutParams(dp(64), dp(64)));

        TextView title = new TextView(this);
        title.setText(R.string.app_name);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setPadding(0, dp(12), 0, dp(8));
        col.addView(title);

        TextView body = new TextView(this);
        body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        body.setLineSpacing(0, 1.25f);
        body.setText("Questa app mette sulla schermata Home il widget del Notiziario, con le notizie del sito "
                + "in un mosaico di foto, titoli e sintesi, aggiornate ogni 30 minuti.\n\n"
                + "Nel widget:\n"
                + "• tocca una notizia per leggerla;\n"
                + "• tocca il nome della sezione per scegliere prima pagina, un tema o un tuo tema personale, "
                + "e se vedere tutte le notizie, solo quelle italiane o solo dal mondo;\n"
                + "• tocca la freccia per aggiornare;\n"
                + "• tocca «Notiziario» per aprire il sito.\n\n"
                + "Più il widget è grande, più il mosaico si vede bene. "
                + "Puoi mettere più widget, ognuno con la sua sezione, e allargarli o restringerli "
                + "tenendoli premuti.");
        col.addView(body);

        Button add = new Button(this);
        add.setText("Aggiungi il widget alla Home");
        add.setOnClickListener(v -> addWidget());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(20);
        col.addView(add, lp);

        Button site = new Button(this);
        site.setText("Apri il Notiziario");
        site.setOnClickListener(v -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(NewsData.SITE)));
            } catch (ActivityNotFoundException ignored) {
                // nessun browser
            }
        });
        col.addView(site, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        note = new TextView(this);
        note.setPadding(0, dp(16), 0, 0);
        note.setText("Se il pulsante non fa nulla: tieni premuto su uno spazio vuoto della Home, "
                + "tocca Widget e cerca Notiziario.");
        col.addView(note);

        ScrollView scroll = new ScrollView(this);
        scroll.setFitsSystemWindows(true);
        scroll.addView(col);
        setContentView(scroll);
    }

    private void addWidget() {
        AppWidgetManager mgr = AppWidgetManager.getInstance(this);
        if (mgr.isRequestPinAppWidgetSupported()) {
            mgr.requestPinAppWidget(new ComponentName(this, NewsWidget.class), null, null);
        } else {
            note.setText("Questa Home non permette di aggiungere il widget da qui: tieni premuto su uno "
                    + "spazio vuoto della Home, tocca Widget e cerca Notiziario.");
        }
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
