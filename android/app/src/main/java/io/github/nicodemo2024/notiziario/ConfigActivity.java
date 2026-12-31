package io.github.nicodemo2024.notiziario;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Typeface;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.List;

/** Scelta di cosa mostra un widget: ambito (tutte, Italia, mondo) e sezione. */
public class ConfigActivity extends Activity {
    private static final String[] SCOPE_IDS = {"", "n", "i"};
    private static final String[] SCOPE_NAMES = {"Tutte", "Italia", "Mondo"};

    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private String scope = "";
    private Intent result;
    private ListView list;
    private TextView status;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        widgetId = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        result = new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
        setResult(RESULT_CANCELED, result);
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }
        scope = Prefs.scope(this, widgetId);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setFitsSystemWindows(true);
        root.setPadding(dp(20), dp(20), dp(20), 0);

        TextView title = new TextView(this);
        title.setText(R.string.config_title);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(title);

        TextView hint = new TextView(this);
        hint.setText("Scegli se vedere tutte le notizie, solo quelle italiane o solo dal mondo, poi tocca una sezione.");
        hint.setPadding(0, dp(6), 0, dp(10));
        root.addView(hint);

        RadioGroup scopes = new RadioGroup(this);
        scopes.setOrientation(RadioGroup.HORIZONTAL);
        for (int i = 0; i < SCOPE_IDS.length; i++) {
            RadioButton b = new RadioButton(this);
            b.setId(100 + i);
            b.setText(SCOPE_NAMES[i]);
            b.setPadding(dp(4), 0, dp(16), 0);
            scopes.addView(b);
            if (SCOPE_IDS[i].equals(scope)) b.setChecked(true);
        }
        scopes.setOnCheckedChangeListener((g, checked) -> scope = SCOPE_IDS[checked - 100]);
        root.addView(scopes);

        status = new TextView(this);
        status.setText("Carico le sezioni…");
        status.setPadding(0, dp(14), 0, dp(4));
        root.addView(status);

        list = new ListView(this);
        list.setChoiceMode(ListView.CHOICE_MODE_SINGLE);
        root.addView(list, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        new Thread(() -> {
            JSONObject data = NewsData.load(getApplicationContext(), 10 * 60 * 1000L);
            List<NewsData.Section> sections = NewsData.sections(data);
            runOnUiThread(() -> show(sections, data));
        }).start();
    }

    private void show(List<NewsData.Section> sections, JSONObject data) {
        if (isFinishing()) return;
        status.setText(data == null
                ? "Nessuna connessione: per ora c'è solo la prima pagina. Riprova quando torna la rete."
                : "Sezioni e temi del sito:");
        list.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_list_item_single_choice, sections));
        String current = Prefs.section(this, widgetId);
        for (int i = 0; i < sections.size(); i++) {
            if (sections.get(i).id.equals(current)) {
                list.setItemChecked(i, true);
                list.setSelection(Math.max(0, i - 2));
            }
        }
        list.setOnItemClickListener((parent, view, pos, id) -> choose(sections.get(pos), data));
    }

    private void choose(NewsData.Section s, JSONObject data) {
        Prefs.save(this, widgetId, s.id, s.name, scope);
        AppWidgetManager mgr = AppWidgetManager.getInstance(this);
        NewsWidget.render(this, mgr, widgetId, data);
        mgr.notifyAppWidgetViewDataChanged(new int[]{widgetId}, R.id.list);
        setResult(RESULT_OK, result);
        finish();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
