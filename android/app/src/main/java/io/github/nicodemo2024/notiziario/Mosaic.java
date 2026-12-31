package io.github.nicodemo2024.notiziario;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedList;
import java.util.List;

/** Dispone le notizie a mosaico: ogni riga dell'elenco è un gruppo da una a tre schede. */
final class Mosaic {
    private Mosaic() {}

    static final int[] LAYOUTS = {R.layout.row_one, R.layout.row_pair, R.layout.row_three,
            R.layout.row_tall_left, R.layout.row_tall_right, R.layout.row_wide_left, R.layout.row_wide_right};

    static final class Row {
        final int layout;
        final List<NewsData.Item> items;

        Row(int layout, List<NewsData.Item> items) {
            this.layout = layout;
            this.items = items;
        }

        /** Vero se la prima scheda della riga è quella grande. */
        boolean lead() {
            return layout == R.layout.row_one || layout == R.layout.row_wide_left || layout == R.layout.row_wide_right;
        }
    }

    /** Una colonna sui widget stretti, due su un telefono, tre su un pieghevole aperto o un tablet. */
    static int columns(int widthDp) {
        return widthDp < 230 ? 1 : widthDp < 480 ? 2 : 3;
    }

    /** Ogni notizia compare una volta sola; quelle con foto (photo) hanno i posti grandi.
     * high: widget alto. Su uno basso a due colonne la scheda grande lo riempirebbe da sola, quindi non è la prima. */
    static List<Row> build(List<NewsData.Item> list, int columns, boolean high) {
        List<Row> out = new ArrayList<>();
        if (columns == 1) {
            for (NewsData.Item it : list) out.add(row(R.layout.row_one, it));
            return out;
        }
        LinkedList<NewsData.Item> photos = new LinkedList<>();
        LinkedList<NewsData.Item> notes = new LinkedList<>();
        for (NewsData.Item it : list) (it.photo != null ? photos : notes).add(it);

        for (int step = columns == 2 && !high ? 1 : 0; !photos.isEmpty() || !notes.isEmpty(); step++) {
            boolean left = step % 4 < 2;
            if (step % 2 == 0 && !photos.isEmpty()) {
                // riga con la foto grande
                if (columns == 2) out.add(row(R.layout.row_one, sharp(photos)));
                else if (near(photos, notes) || photos.size() >= 3) {
                    LinkedList<NewsData.Item> side = near(photos, notes) ? notes : photos;
                    out.add(row(left ? R.layout.row_wide_left : R.layout.row_wide_right,
                            sharp(photos), side.poll(), side.poll()));
                } else out.add(even(photos, notes, columns));
            } else if (columns == 2 && near(photos, notes)) {
                // foto alta accanto a due notizie
                out.add(row(left ? R.layout.row_tall_left : R.layout.row_tall_right,
                        photos.poll(), notes.poll(), notes.poll()));
            } else {
                out.add(even(photos, notes, columns));
            }
        }
        return out;
    }

    /** Ci sono due notizie senza foto di importanza vicina: altrimenti salirebbero in cima solo per fare il mosaico. */
    private static boolean near(LinkedList<NewsData.Item> photos, LinkedList<NewsData.Item> notes) {
        return !photos.isEmpty() && notes.size() >= 2 && notes.get(1).rank - photos.peek().rank <= 10;
    }

    /** Riga di schede uguali, tutte con foto o tutte senza finché bastano: comincia dalla notizia più importante. */
    private static Row even(LinkedList<NewsData.Item> photos, LinkedList<NewsData.Item> notes, int columns) {
        int n = Math.min(columns, photos.size() + notes.size());
        boolean notesFirst = photos.size() < n && notes.size() >= n || photos.isEmpty()
                || notes.size() >= n && notes.peek().rank < photos.peek().rank;
        LinkedList<NewsData.Item> first = notesFirst ? notes : photos;
        LinkedList<NewsData.Item> second = first == notes ? photos : notes;
        NewsData.Item[] its = new NewsData.Item[n];
        for (int i = 0; i < n; i++) its[i] = first.isEmpty() ? second.poll() : first.poll();
        return row(n == 1 ? R.layout.row_one : n == 2 ? R.layout.row_pair : R.layout.row_three, its);
    }

    /** La prima foto abbastanza larga da non sgranare in grande; se non c'è, la prima. */
    private static NewsData.Item sharp(LinkedList<NewsData.Item> photos) {
        for (NewsData.Item it : photos) {
            if (it.photo.getWidth() >= 440) {
                photos.remove(it);
                return it;
            }
        }
        return photos.poll();
    }

    private static Row row(int layout, NewsData.Item... its) {
        return new Row(layout, Arrays.asList(its));
    }
}
