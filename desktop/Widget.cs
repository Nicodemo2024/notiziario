// Widget del Notiziario per il desktop di Windows: la stessa idea dell'app Android.
// Legge data/widget.json dal sito e apre gli articoli nel browser predefinito.
// Si compila con build.ps1 (compilatore di .NET Framework 4, C# 5): niente da installare.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Shell;
using System.Windows.Threading;
using Microsoft.Win32;

[assembly: AssemblyTitle("Notiziario widget")]
[assembly: AssemblyProduct("Notiziario")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Program
{
    // le prove non disturbano il widget già aperto
    static readonly string Name = @"Local\Notiziario-widget" + (Environment.GetEnvironmentVariable("NOTIZIARIO_OPEN_LOG") == null ? "" : "-prova");

    [STAThread]
    static void Main(string[] args)
    {
        bool first;
        using (EventWaitHandle show = new EventWaitHandle(false, EventResetMode.AutoReset, Name, out first))
        {
            if (!first) { show.Set(); return; }   // è già aperto: si fa solo vedere
            ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;   // TLS 1.2
            ServicePointManager.DefaultConnectionLimit = 6;
            Application app = new Application();
            app.ShutdownMode = ShutdownMode.OnMainWindowClose;
            Widget w = new Widget(Array.IndexOf(args, "--avvio") >= 0);
            app.MainWindow = w.Win;
            RegisteredWaitHandle wait = ThreadPool.RegisterWaitForSingleObject(show,
                delegate { app.Dispatcher.BeginInvoke(new Action(w.BringUp)); }, null, -1, false);
            w.Win.Show();
            app.Run();
            wait.Unregister(null);
        }
    }
}

class Item
{
    public string Title, Url, Outlet, Img, Scope, Summary;
    public long Ts;
    public int Outlets;
    public Brush Color;
}

class Section
{
    public string Id, Name;
    public bool Custom;
    public Brush Color;
    public List<Item> Items = new List<Item>();
}

class News
{
    public long Generated;
    public List<Section> Sections = new List<Section>();

    static object Get(Dictionary<string, object> o, string k) { object v; return o != null && o.TryGetValue(k, out v) ? v : null; }
    static string Str(Dictionary<string, object> o, string k) { return Convert.ToString(Get(o, k), CultureInfo.InvariantCulture) ?? ""; }
    static long Num(Dictionary<string, object> o, string k)
    {
        try { return Convert.ToInt64(Get(o, k), CultureInfo.InvariantCulture); } catch (Exception) { return 0; }
    }
    static Brush Paint(string hex)
    {
        Brush b;
        try { b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex)); }
        catch (Exception) { b = new SolidColorBrush(Color.FromRgb(0x47, 0x55, 0x69)); }
        b.Freeze();
        return b;
    }

    public static bool IsWeb(string url)
    {
        Uri u;
        return Uri.TryCreate(url, UriKind.Absolute, out u) && (u.Scheme == "http" || u.Scheme == "https");
    }

    public static News Parse(string json)
    {
        JavaScriptSerializer js = new JavaScriptSerializer();
        js.MaxJsonLength = 8 << 20;
        Dictionary<string, object> root = js.DeserializeObject(json) as Dictionary<string, object>;
        object[] secs = Get(root, "sections") as object[];
        if (secs == null || secs.Length == 0) throw new InvalidDataException("sezioni mancanti");
        News n = new News();
        n.Generated = Num(root, "generated");
        foreach (object so in secs)
        {
            Dictionary<string, object> s = so as Dictionary<string, object>;
            if (s == null) continue;
            Section sec = new Section();
            sec.Id = Str(s, "id"); sec.Name = Str(s, "name"); sec.Color = Paint(Str(s, "color")); sec.Custom = Get(s, "custom") is bool;
            object[] items = Get(s, "items") as object[];
            if (items != null) foreach (object io in items)
            {
                Dictionary<string, object> o = io as Dictionary<string, object>;
                Item it = new Item();
                it.Title = Str(o, "t"); it.Url = Str(o, "u"); it.Outlet = Str(o, "o"); it.Img = Str(o, "img").Replace("bbci.co.uk/ace/standard/240/", "bbci.co.uk/ace/standard/640/");   // la BBC propone la foto piccola
                it.Scope = Str(o, "s"); it.Summary = Str(o, "d");
                it.Ts = Num(o, "ts"); it.Outlets = (int)Num(o, "n"); it.Color = Paint(Str(o, "c"));
                if (it.Title != "" && IsWeb(it.Url)) sec.Items.Add(it);
            }
            n.Sections.Add(sec);
        }
        return n;
    }
}

class Widget
{
    static readonly string Site = Environment.GetEnvironmentVariable("NOTIZIARIO_SITO") ?? "https://nicodemo2024.github.io/notiziario/";   // la variabile serve alle prove
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    static readonly Geometry Bookmark = Geometry.Parse("M0.7,0.7 H10.3 V14 L5.5,10 L0.7,14 Z");
    static readonly string Dir = Environment.GetEnvironmentVariable("NOTIZIARIO_DATI") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Notiziario", "widget");
    static readonly string CacheFile = Path.Combine(Dir, "widget.json"), OptFile = Path.Combine(Dir, "options.json");
    static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    public readonly Window Win;
    readonly Grid head, body;
    readonly TextBlock status, empty, sectionName;
    readonly Border sectionColor;
    readonly Button refresh, more, sectionBtn, lockBtn;
    readonly RadioButton scopeAll, scopeN, scopeI;
    readonly StackPanel list, track;
    readonly Border ticker;
    readonly ScrollViewer scroll;
    readonly DispatcherTimer timer;
    readonly Dictionary<string, ImageSource> thumbs = new Dictionary<string, ImageSource>();
    readonly SemaphoreSlim slots = new SemaphoreSlim(4);
    readonly List<Action> agos = new List<Action>();

    News news;
    bool loading, offline, onTop, moved, locked, placing, tickerOn = true, mosaicOn = true;
    long tickerGen;
    AnimationClock tickerClock;
    DateTime lastTry;
    string section = "home", scope = "";
    List<string> read = new List<string>(), sent = new List<string>();

    public Widget(bool quiet)
    {
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("Widget.xaml")) Win = (Window)XamlReader.Load(s);
        head = Find<Grid>("Head"); body = Find<Grid>("Body"); status = Find<TextBlock>("Status"); empty = Find<TextBlock>("Empty");
        sectionName = Find<TextBlock>("SectionName"); sectionColor = Find<Border>("SectionColor");
        refresh = Find<Button>("Refresh"); more = Find<Button>("More"); sectionBtn = Find<Button>("Section"); lockBtn = Find<Button>("Lock");
        scopeAll = Find<RadioButton>("ScopeAll"); scopeN = Find<RadioButton>("ScopeN"); scopeI = Find<RadioButton>("ScopeI");
        track = Find<StackPanel>("Track"); ticker = Find<Border>("Ticker");
        list = Find<StackPanel>("List"); scroll = Find<ScrollViewer>("Scroll");

        Rect wa = SystemParameters.WorkArea;
        Win.Left = wa.Right - Win.Width - 20; Win.Top = wa.Top + 20;
        LoadOptions();
        KeepOnScreen();
        Theme();
        Win.ShowActivated = !quiet;

        head.MouseLeftButtonDown += delegate(object o, MouseButtonEventArgs e) { if (!locked && e.ButtonState == MouseButtonState.Pressed) { Win.DragMove(); KeepOnScreen(); SaveOptions(); } };
        Find<Button>("Title").Click += delegate { Open(Site); };
        Find<Button>("OpenSection").Click += delegate { Open(section == "home" ? Site : Site + "#/tema/" + Uri.EscapeDataString(section)); };
        Find<Button>("OpenSaved").Click += delegate { Open(Site + "#/salvate"); };
        refresh.Click += delegate { Load(true); };
        ticker.MouseEnter += delegate { if (tickerClock != null) tickerClock.Controller.Pause(); };
        ticker.MouseLeave += delegate { if (tickerClock != null) tickerClock.Controller.Resume(); };
        lockBtn.Click += delegate { locked = !locked; ShowLock(); SaveOptions(); };
        ShowLock();
        more.Click += delegate { Drop(OptionsMenu(), more, PlacementMode.Bottom); };
        sectionBtn.Click += delegate { if (news != null) Drop(SectionMenu(), sectionBtn, PlacementMode.Bottom); };
        head.MouseRightButtonUp += delegate { Drop(OptionsMenu(), head, PlacementMode.MousePoint); };
        (scope == "n" ? scopeN : scope == "i" ? scopeI : scopeAll).IsChecked = true;
        scopeAll.Checked += delegate { SetScope(""); };
        scopeN.Checked += delegate { SetScope("n"); };
        scopeI.Checked += delegate { SetScope("i"); };
        Win.PreviewKeyDown += delegate(object o, KeyEventArgs e) { if (e.Key == Key.F5) { Load(true); e.Handled = true; } };
        Win.SourceInitialized += delegate { Native(); };
        Win.Closing += delegate { SaveOptions(); };
        DispatcherTimer resized = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(150) };
        resized.Tick += delegate { resized.Stop(); if (mosaicOn && Math.Abs(Win.ActualWidth - shownWidth) > 1) Render(true); };
        Win.SizeChanged += delegate { moved = true; resized.Stop(); resized.Start(); };
        Win.LocationChanged += delegate { moved = true; };
        Win.Closed += delegate { if (hook != IntPtr.Zero) UnhookWinEvent(hook); SystemEvents.UserPreferenceChanged -= OnPreference; SystemEvents.DisplaySettingsChanged -= OnDisplay; };
        SystemEvents.UserPreferenceChanged += OnPreference;
        SystemEvents.DisplaySettingsChanged += OnDisplay;

        try { if (File.Exists(CacheFile)) news = News.Parse(File.ReadAllText(CacheFile, Encoding.UTF8)); } catch (Exception) { }
        Render(false);
        Load(true);
        timer = new DispatcherTimer();
        timer.Interval = TimeSpan.FromSeconds(30);
        timer.Tick += delegate
        {
            foreach (Action a in agos) a();
            if (moved) SaveOptions();             // così resta dov'è anche se il PC si spegne
            // il sito si aggiorna ogni mezz'ora; senza rete si riprova più spesso
            if (DateTime.UtcNow - lastTry > TimeSpan.FromMinutes(offline ? 1 : 10)) Load(false);
        };
        timer.Start();
    }

    T Find<T>(string name) where T : class { return (T)Win.FindName(name); }

    // ---- notizie ----
    void Load(bool asked)
    {
        if (loading) return;
        loading = true; lastTry = DateTime.UtcNow;
        refresh.IsEnabled = false;
        if (asked) status.Text = "Aggiorno…";
        ThreadPool.QueueUserWorkItem(delegate
        {
            News fresh = null;
            try
            {
                string txt = Encoding.UTF8.GetString(Download(Site + "data/widget.json?t=" + DateTime.UtcNow.Ticks, 4 << 20));
                fresh = News.Parse(txt);          // si tiene solo un file valido
                Directory.CreateDirectory(Dir);
                File.WriteAllText(CacheFile, txt, new UTF8Encoding(false));
            }
            catch (Exception) { }                 // niente rete: resta l'ultima copia
            Win.Dispatcher.BeginInvoke(new Action(delegate
            {
                loading = false; refresh.IsEnabled = true;
                offline = fresh == null;
                bool changed = fresh != null && (news == null || fresh.Generated != news.Generated);
                if (changed) news = fresh;
                if (changed || news == null) Render(true); else Status();
            }));
        });
    }

    static byte[] Download(string url, int max)
    {
        HttpWebRequest r = (HttpWebRequest)WebRequest.Create(url);
        r.UserAgent = "Notiziario-widget (Windows)";
        r.Timeout = 15000; r.ReadWriteTimeout = 20000;
        r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
        using (WebResponse resp = r.GetResponse())
        using (Stream s = resp.GetResponseStream())
        using (MemoryStream m = new MemoryStream())
        {
            byte[] b = new byte[16384];
            int n;
            while ((n = s.Read(b, 0, b.Length)) > 0) { m.Write(b, 0, n); if (m.Length > max) throw new IOException("file troppo grande"); }
            return m.ToArray();
        }
    }

    Section Current()
    {
        if (news == null) return null;
        foreach (Section s in news.Sections) if (s.Id == section) return s;
        return news.Sections[0];
    }

    void Status()
    {
        if (news == null) { status.Text = offline ? "Nessuna connessione" : "Carico le notizie…"; return; }
        DateTime t = Epoch.AddSeconds(news.Generated).ToLocalTime();
        string when = t.Date == DateTime.Today ? "alle " + t.ToString("HH:mm") : "il " + t.ToString("d MMMM, HH:mm", new CultureInfo("it-IT"));
        status.Text = offline ? "Nessuna connessione, notizie aggiornate " + when : "Notizie aggiornate " + when;
    }

    void Render(bool keepPlace)
    {
        double y = keepPlace ? scroll.VerticalOffset : 0;
        Status();
        Ticker();
        list.Children.Clear(); agos.Clear();
        list.Margin = mosaicOn ? new Thickness(4, 3, 4, 4) : new Thickness(5, 5, 3, 5);
        body.SetResourceReference(Panel.BackgroundProperty, mosaicOn ? "Bg" : "Panel");
        Section sec = Current();
        if (sec != null)
        {
            sectionName.Text = sec.Name; sectionColor.Background = sec.Color;
            List<Item> items = sec.Items.FindAll(delegate(Item it) { return scope == "" || it.Scope == scope; });
            if (mosaicOn) Mosaic(items); else foreach (Item it in items) list.Children.Add(Row(it));
        }
        else { sectionName.Text = "Prima pagina"; sectionColor.Background = Brushes.Transparent; }
        empty.Text = list.Children.Count > 0 ? "" : news != null ? "Nessuna notizia qui. Scegli un’altra sezione, oppure «Tutte»."
            : offline ? "Nessuna connessione: le notizie arrivano appena torna la rete." : "Carico le notizie…";
        scroll.ScrollToVerticalOffset(y);
    }

    static string Ago(long ts)
    {
        if (ts <= 0) return "";
        long s = (long)(DateTime.UtcNow - Epoch).TotalSeconds - ts;
        if (s < 60) return "adesso";
        if (s < 3600) return (s / 60) + " min fa";
        if (s < 7200) return "1 ora fa";
        if (s < 86400) return (s / 3600) + " ore fa";
        return s < 2 * 86400 ? "ieri" : (s / 86400) + " giorni fa";
    }

    // ---- pezzi comuni a elenco e mosaico ----
    TextBlock Meta(Item it)
    {
        TextBlock meta = new TextBlock { FontSize = 12, TextTrimming = TextTrimming.CharacterEllipsis };
        meta.SetResourceReference(TextBlock.ForegroundProperty, "Muted");
        Action ago = delegate
        {
            List<string> p = new List<string>();
            if (it.Outlet != "") p.Add(it.Outlet);
            if (it.Ts > 0) p.Add(Ago(it.Ts));
            if (it.Outlets > 1) p.Add(it.Outlets + " testate");
            meta.Text = string.Join(", ", p.ToArray());
        };
        ago(); agos.Add(ago);
        return meta;
    }

    static TextBlock Text(string text, double size, double line, int lines)
    {
        // righe da 20, 24 o 28: numeri interi di pixel anche con lo schermo al 125 o 150%, altrimenti l'ultima riga sparisce
        return new TextBlock { Text = text, FontSize = size, LineHeight = line, MaxHeight = line * lines + 2, TextWrapping = TextWrapping.Wrap, TextTrimming = TextTrimming.CharacterEllipsis };
    }

    // Il segnalibro sta sopra la notizia, non dentro: un pulsante dentro l'altro confonde la tastiera
    UIElement Cell(Item it, UIElement content, TextBlock title, string style, Thickness saveAt)
    {
        Button open = new Button { Content = content, Style = (Style)Win.FindResource(style), ToolTip = it.Title + "\nLeggi su " + (it.Outlet != "" ? it.Outlet : "sito") };
        ToolTipService.SetInitialShowDelay(open, 900);
        AutomationProperties.SetName(open, it.Title);
        if (read.Contains(it.Url)) title.Opacity = .58;
        open.Click += delegate { if (Open(it.Url)) { title.Opacity = .58; Remember(read, it.Url); } };

        bool done = sent.Contains(it.Url);
        Button save = new Button { Style = (Style)Win.FindResource("Icon"), Width = 28, Height = 26, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom, Margin = saveAt };
        save.ToolTip = done ? "GiÃ  mandata alle notizie salvate" : "Salva nel Notiziario";
        System.Windows.Shapes.Path mark = new System.Windows.Shapes.Path { Data = Bookmark, StrokeThickness = 1.3, StrokeLineJoin = PenLineJoin.Round, HorizontalAlignment = HorizontalAlignment.Center };
        mark.SetResourceReference(System.Windows.Shapes.Shape.StrokeProperty, done ? "Accent" : "Muted");
        if (done) mark.SetResourceReference(System.Windows.Shapes.Shape.FillProperty, "Accent");
        save.Content = mark;
        AutomationProperties.SetName(save, "Salva: " + it.Title);
        save.Click += delegate
        {
            if (!Open(Site + "#/salva/" + Uri.EscapeDataString(it.Url))) return;
            save.ToolTip = "GiÃ  mandata alle notizie salvate";
            mark.SetResourceReference(System.Windows.Shapes.Shape.StrokeProperty, "Accent");
            mark.SetResourceReference(System.Windows.Shapes.Shape.FillProperty, "Accent");
            Remember(sent, it.Url);
        };
        Grid cell = new Grid();
        cell.Children.Add(open); cell.Children.Add(save);
        return cell;
    }

    UIElement Row(Item it)
    {
        Grid g = new Grid();
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(3) });
        g.ColumnDefinitions.Add(new ColumnDefinition());
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.Children.Add(new Border { Background = it.Color, CornerRadius = new CornerRadius(1.5) });

        StackPanel text = new StackPanel { Margin = new Thickness(10, 0, 0, 0) };
        TextBlock title = Text(it.Title, 13.5, 20, 3), meta = Meta(it);
        title.FontWeight = FontWeights.SemiBold; meta.Margin = new Thickness(0, 4, 34, 0);
        text.Children.Add(title); text.Children.Add(meta);
        Grid.SetColumn(text, 1); g.Children.Add(text);

        bool photo = News.IsWeb(it.Img);
        if (photo)
        {
            Border pic = new Border { Width = 66, Height = 66, CornerRadius = new CornerRadius(8), Margin = new Thickness(10, 0, 0, 0), VerticalAlignment = VerticalAlignment.Top, Visibility = Visibility.Collapsed };
            Grid.SetColumn(pic, 2); g.Children.Add(pic);
            Thumb(it.Img, pic);
        }
        return Cell(it, g, title, "Row", new Thickness(0, 0, photo ? 88 : 8, 5));
    }

    // ---- mosaico: una scheda grande con foto, schede medie, e le notizie senza foto a coppie ----
    const double Gap = 5;                         // margine attorno a ogni scheda
    double shownWidth, colWidth;

    void Mosaic(List<Item> items)
    {
        shownWidth = Win.ActualWidth > 0 ? Win.ActualWidth : Win.Width;
        double room = shownWidth - 2 - 8 - 9;     // bordo, margini dell'elenco, barra di scorrimento
        int cols = room < 330 ? 1 : room < 690 ? 2 : (int)(room / 235);
        double w = room / cols, h = cols == 1 ? Math.Round(w * .5) + 130 : cols == 2 ? Math.Round(w * .5) + 140 : Math.Round(w * .45) + 120;
        colWidth = w;
        List<Item> photos = new List<Item>(), texts = new List<Item>();
        foreach (Item it in items) (News.IsWeb(it.Img) ? photos : texts).Add(it);

        bool right = false;
        while (photos.Count + texts.Count > 0)
        {
            // scheda grande: su due colonne occupa tutta la riga, su tre o piÃ¹ Ã¨ alta come due schede
            if (cols > 1 && photos.Count > 0 && photos.Count - 1 + (texts.Count + 1) / 2 >= 2 * (cols - 2))
            {
                Grid g = Block(cols, cols == 2 ? Math.Round(room * .5) + 128 : h, cols == 2 ? 1 : 2);
                int at = right ? cols - 2 : 0;
                Item lead = photos.Find(delegate(Item x) { return !x.Img.Contains("width=140"); }) ?? photos[0];   // non una foto minuscola
                photos.Remove(lead);
                Put(g, Card(lead, true, cols > 2), 0, at, 2, cols == 2 ? 1 : 2);
                if (cols > 2) for (int y = 0; y < 2; y++) for (int x = 0; x < cols; x++) if (x < at || x > at + 1) Put(g, Next(photos, texts, items, h), y, x, 1, 1);
                right = !right;
            }
            for (int n = cols == 2 ? 2 : 1; n > 0 && photos.Count + texts.Count > 0; n--)
            {
                Grid g = Block(cols, h, 1);
                for (int x = 0; x < cols && photos.Count + texts.Count > 0; x++)
                {
                    UIElement e = Next(photos, texts, items, h);
                    Put(g, e, 0, x, photos.Count + texts.Count == 0 ? cols - x : 1, 1);   // l'ultima riempie la riga
                }
            }
        }
    }

    Grid Block(int cols, double height, int rows)
    {
        Grid g = new Grid();
        for (int i = 0; i < cols; i++) g.ColumnDefinitions.Add(new ColumnDefinition());
        for (int i = 0; i < rows; i++) g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(height) });
        list.Children.Add(g);
        return g;
    }
    static void Put(Grid g, UIElement e, int row, int col, int colSpan, int rowSpan)
    {
        Grid.SetRow(e, row); Grid.SetColumn(e, col); Grid.SetColumnSpan(e, colSpan); Grid.SetRowSpan(e, rowSpan);
        g.Children.Add(e);
    }

    // La prossima casella, in ordine di importanza: una notizia con foto, oppure due senza
    UIElement Next(List<Item> photos, List<Item> texts, List<Item> order, double height)
    {
        if (texts.Count == 0 || (photos.Count > 0 && order.IndexOf(photos[0]) < order.IndexOf(texts[0])))
        {
            Item it = photos[0]; photos.RemoveAt(0);
            return Card(it, false, false);
        }
        Item a = texts[0]; texts.RemoveAt(0);
        // a coppie solo i titoli che stanno interi in mezza scheda; gli altri hanno una scheda tutta loro
        int lines = Math.Max(2, (int)((height / 2 - 2 * Gap - 42) / 20));
        int fits = (int)(lines * (colWidth - 34) / 8);
        int second = a.Title.Length > fits ? -1 : texts.FindIndex(delegate(Item x) { return x.Title.Length <= fits; });
        if (second < 0) return Note(a, 0, true);
        Item b = texts[second]; texts.RemoveAt(second);
        Grid two = new Grid();
        two.RowDefinitions.Add(new RowDefinition()); two.RowDefinitions.Add(new RowDefinition());
        Put(two, Note(a, lines, false), 0, 0, 1, 1); Put(two, Note(b, lines, false), 1, 0, 1, 1);
        return two;
    }

    UIElement Card(Item it, bool lead, bool tall)
    {
        TextBlock title = lead ? (tall ? Text(it.Title, 20, 28, 3) : Text(it.Title, 17, 24, 3)) : Text(it.Title, 14, 20, 4);
        title.FontWeight = lead ? FontWeights.Bold : FontWeights.SemiBold;
        StackPanel text = new StackPanel { Margin = new Thickness(12, 9, 12, 11) };
        text.Children.Add(title);
        if (lead && it.Summary != "") text.Children.Add(Summary(it, 2));
        text.Children.Add(MetaLine(it));
        Border pic = new Border { CornerRadius = new CornerRadius(12, 12, 0, 0) };
        pic.SetResourceReference(Border.BackgroundProperty, "Over");
        RenderOptions.SetBitmapScalingMode(pic, BitmapScalingMode.HighQuality);
        Thumb(it.Img, pic);
        DockPanel d = new DockPanel();
        DockPanel.SetDock(text, Dock.Bottom);
        d.Children.Add(text); d.Children.Add(pic);
        return Framed(it, d, title);
    }

    // Notizia senza foto: riquadro tinto con il colore del tema
    UIElement Note(Item it, int lines, bool full)
    {
        TextBlock title = !full ? Text(it.Title, 14, 20, lines) : colWidth < 220 ? Text(it.Title, 14, 20, it.Summary != "" ? 6 : 8) : Text(it.Title, 17, 24, it.Summary != "" ? 4 : 6);
        title.FontWeight = FontWeights.SemiBold;
        UIElement meta = MetaLine(it);
        DockPanel d = new DockPanel { Margin = new Thickness(12, 9, 12, 11), LastChildFill = false };
        DockPanel.SetDock(meta, Dock.Bottom); DockPanel.SetDock(title, Dock.Top);
        d.Children.Add(meta); d.Children.Add(title);
        if (full && it.Summary != "") { TextBlock s = Summary(it, colWidth < 220 ? 2 : 3); DockPanel.SetDock(s, Dock.Top); d.Children.Add(s); }
        Grid g = new Grid();
        g.Children.Add(new Border { Background = it.Color, Opacity = .13, CornerRadius = new CornerRadius(12) });
        g.Children.Add(d);
        return Framed(it, g, title);
    }

    TextBlock Summary(Item it, int lines)
    {
        TextBlock s = Text(it.Summary, 13, 20, lines);
        s.Margin = new Thickness(0, 4, 0, 0);
        s.SetResourceReference(TextBlock.ForegroundProperty, "Soft");
        return s;
    }

    UIElement MetaLine(Item it)
    {
        DockPanel d = new DockPanel { Margin = new Thickness(0, 5, 26, 0) };
        d.Children.Add(new Border { Width = 8, Height = 8, CornerRadius = new CornerRadius(2.5), Background = it.Color, Margin = new Thickness(0, 1, 7, 0) });
        d.Children.Add(Meta(it));
        return d;
    }

    UIElement Framed(Item it, UIElement content, TextBlock title)
    {
        FrameworkElement e = (FrameworkElement)Cell(it, content, title, "Card", new Thickness(0, 0, 7, 6));
        e.Margin = new Thickness(Gap);
        return e;
    }
    // ---- carosello in fondo: le notizie principali della prima pagina, in ciclo continuo ----
    void Ticker()
    {
        ticker.Visibility = tickerOn && news != null ? Visibility.Visible : Visibility.Collapsed;
        if (tickerOn && news != null && news.Generated == tickerGen) return;   // non riparte a ogni clic
        track.Children.Clear();
        track.RenderTransform = null; tickerClock = null; tickerGen = 0;
        if (!tickerOn || news == null) return;
        tickerGen = news.Generated;
        List<Item> top = news.Sections[0].Items;
        if (top.Count == 0) { ticker.Visibility = Visibility.Collapsed; return; }
        if (top.Count > 14) top = top.GetRange(0, 14);
        foreach (int copy in new int[] { 0, 1 }) foreach (Item it in top) track.Children.Add(Tick(it));   // due copie: il giro ricomincia senza salti
        track.Measure(new Size(double.PositiveInfinity, 34));
        double half = track.DesiredSize.Width / 2;
        DoubleAnimation a = new DoubleAnimation(0, -half, TimeSpan.FromSeconds(half / 45)) { RepeatBehavior = RepeatBehavior.Forever };
        Timeline.SetDesiredFrameRate(a, 30);
        TranslateTransform move = new TranslateTransform();
        track.RenderTransform = move;
        tickerClock = a.CreateClock();
        move.ApplyAnimationClock(TranslateTransform.XProperty, tickerClock);
        if (ticker.IsMouseOver) tickerClock.Controller.Pause();
    }

    UIElement Tick(Item item)
    {
        Item it = item;
        StackPanel p = new StackPanel { Orientation = Orientation.Horizontal };
        p.Children.Add(new Border { Width = 8, Height = 8, CornerRadius = new CornerRadius(2.5), Background = it.Color, Margin = new Thickness(0, 1, 8, 0) });
        p.Children.Add(new TextBlock { Text = it.Title, FontSize = 13 });
        TextBlock outlet = new TextBlock { Text = it.Outlet, FontSize = 12, Margin = new Thickness(8, 1, 0, 0) };
        outlet.SetResourceReference(TextBlock.ForegroundProperty, "TickMuted");
        p.Children.Add(outlet);
        Button b = new Button { Content = p, Style = (Style)Win.FindResource("Tick"), Height = 34, ToolTip = "Leggi su " + (it.Outlet != "" ? it.Outlet : "sito") };
        AutomationProperties.SetName(b, "In breve: " + it.Title);
        b.Click += delegate { if (Open(it.Url)) Remember(read, it.Url); };
        return b;
    }

    void Thumb(string url, Border pic)
    {
        ImageSource known;
        if (thumbs.TryGetValue(url, out known)) { if (known != null) Show(pic, known); return; }
        ThreadPool.QueueUserWorkItem(delegate
        {
            ImageSource src = null;
            slots.Wait();
            try
            {
                byte[] data = Download(url, 6 << 20);
                int size = BitmapDecoder.Create(new MemoryStream(data), BitmapCreateOptions.DelayCreation, BitmapCacheOption.None).Frames[0].PixelWidth;
                BitmapImage b = new BitmapImage();
                b.BeginInit(); b.CacheOption = BitmapCacheOption.OnLoad; b.DecodePixelWidth = Math.Min(size, 640); b.StreamSource = new MemoryStream(data); b.EndInit(); b.Freeze();
                src = b;
            }
            catch (Exception) { }                 // foto non disponibile: la notizia resta senza
            finally { slots.Release(); }
            Win.Dispatcher.BeginInvoke(new Action(delegate { if (thumbs.Count > 90) thumbs.Clear(); thumbs[url] = src; if (src != null) Show(pic, src); }));
        });
    }
    static void Show(Border pic, ImageSource src)
    {
        pic.Background = new ImageBrush(src) { Stretch = Stretch.UniformToFill, AlignmentY = AlignmentY.Top };   // in alto ci sono i volti
        pic.Visibility = Visibility.Visible;
    }

    // ---- browser ----
    bool Open(string url)
    {
        if (!News.IsWeb(url)) return false;
        string log = Environment.GetEnvironmentVariable("NOTIZIARIO_OPEN_LOG");   // solo per le prove: scrive invece di aprire
        if (!string.IsNullOrEmpty(log)) { File.AppendAllText(log, url + "\r\n"); return true; }
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); return true; }
        catch (Exception) { status.Text = "Non riesco ad aprire il browser"; return false; }
    }

    void Remember(List<string> l, string url)
    {
        l.Remove(url); l.Add(url);
        if (l.Count > 300) l.RemoveRange(0, l.Count - 300);
        SaveOptions();
    }

    // ---- menu ----
    void Drop(ContextMenu m, UIElement at, PlacementMode mode) { m.Resources.MergedDictionaries.Add(Win.Resources); m.PlacementTarget = at; m.Placement = mode; m.IsOpen = true; }

    static MenuItem Entry(string text, bool on, Action run)
    {
        MenuItem m = new MenuItem { Header = text, IsChecked = on };
        m.Click += delegate { run(); };
        return m;
    }

    ContextMenu SectionMenu()
    {
        ContextMenu m = new ContextMenu();
        foreach (Section s in news.Sections)
        {
            Section sec = s;
            MenuItem e = Entry(sec.Name, false, delegate { section = sec.Id; SaveOptions(); Render(false); });
            e.Icon = new Border { Width = 10, Height = 10, CornerRadius = new CornerRadius(3), Background = sec.Color };
            if (sec == Current()) e.FontWeight = FontWeights.Bold;
            m.Items.Add(e);
        }
        return m;
    }

    ContextMenu OptionsMenu()
    {
        ContextMenu m = new ContextMenu();
        m.Items.Add(Entry("Sempre in primo piano", onTop, delegate { onTop = !onTop; Place(onTop ? -1 : -2); SaveOptions(); }));
        m.Items.Add(Entry("Mosaico con foto", mosaicOn, delegate { mosaicOn = !mosaicOn; Render(false); SaveOptions(); }));
        m.Items.Add(Entry("Notizie scorrevoli in basso", tickerOn, delegate { tickerOn = !tickerOn; Ticker(); SaveOptions(); }));
        m.Items.Add(Entry("Avvia con Windows", AutoStart(), delegate { SetAutoStart(!AutoStart()); }));
        m.Items.Add(Entry("Chiudi il widget", false, delegate { Win.Close(); }));
        return m;
    }

    static string StartCommand { get { return "\"" + Assembly.GetExecutingAssembly().Location + "\" --avvio"; } }
    static bool AutoStart()
    {
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunKey)) return k != null && string.Equals(k.GetValue("NotiziarioWidget") as string, StartCommand, StringComparison.OrdinalIgnoreCase);
    }
    static void SetAutoStart(bool on)
    {
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(RunKey)) { if (on) k.SetValue("NotiziarioWidget", StartCommand); else k.DeleteValue("NotiziarioWidget", false); }
    }

    void SetScope(string s) { scope = s; SaveOptions(); Render(false); }

    // ---- colori: seguono il tema chiaro o scuro delle app di Windows ----
    void OnPreference(object o, UserPreferenceChangedEventArgs e) { Win.Dispatcher.BeginInvoke(new Action(Theme)); }
    void Theme()
    {
        object v = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
        bool dark = v is int && (int)v == 0;
        string force = Environment.GetEnvironmentVariable("NOTIZIARIO_TEMA");
        if (!string.IsNullOrEmpty(force)) dark = force == "scuro";
        string[] names = { "Bg", "Panel", "Ink", "Soft", "Muted", "Line", "Over", "Accent", "TickBg", "TickInk", "TickMuted", "TickOver" };
        string[] c = dark ? new string[] { "#0F1623", "#172131", "#E8EDF5", "#C7D0DD", "#93A0B4", "#33425A", "#22304A", "#8DB0FF", "#05080E", "#E8EDF5", "#93A0B4", "#1B2536" }
                          : new string[] { "#EDF0F4", "#FFFFFF", "#142033", "#2C3A52", "#5A6578", "#CDD4DE", "#E3E9F2", "#1D4ED8", "#142033", "#F1F4F9", "#A9B4C6", "#26364F" };
        for (int i = 0; i < names.Length; i++)
        {
            SolidColorBrush b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(c[i])); b.Freeze();
            Win.Resources[names[i]] = b;
        }
    }

    // ---- posizione e preferenze ----
    void OnDisplay(object o, EventArgs e) { Win.Dispatcher.BeginInvoke(new Action(KeepOnScreen)); }
    void KeepOnScreen()
    {
        placing = true;                           // anche bloccato, non deve restare fuori dagli schermi
        double l = SystemParameters.VirtualScreenLeft, t = SystemParameters.VirtualScreenTop, w = SystemParameters.VirtualScreenWidth, h = SystemParameters.VirtualScreenHeight;
        Win.Left = Math.Max(l, Math.Min(Win.Left, l + w - Win.Width));
        Win.Top = Math.Max(t, Math.Min(Win.Top, t + h - 80));
        placing = false;
    }

    void LoadOptions()
    {
        try
        {
            if (!File.Exists(OptFile)) return;
            Dictionary<string, object> o = (Dictionary<string, object>)new JavaScriptSerializer().DeserializeObject(File.ReadAllText(OptFile, Encoding.UTF8));
            object v;
            locked = o.TryGetValue("locked", out v) && v is bool && (bool)v;
            mosaicOn = !(o.TryGetValue("mosaic", out v) && v is bool && !(bool)v);
            tickerOn = !(o.TryGetValue("ticker", out v) && v is bool && !(bool)v);
            onTop = (bool)o["top"]; section = (string)o["section"]; scope = (string)o["scope"];
            foreach (object u in (object[])o["read"]) read.Add((string)u);
            foreach (object u in (object[])o["sent"]) sent.Add((string)u);
            double w = Convert.ToDouble(o["w"]), h = Convert.ToDouble(o["h"]);
            if (w >= Win.MinWidth && h >= Win.MinHeight) { Win.Width = w; Win.Height = h; Win.Left = Convert.ToDouble(o["x"]); Win.Top = Convert.ToDouble(o["y"]); }
        }
        catch (Exception) { }                     // file rovinato: si riparte dalle impostazioni iniziali
    }

    void SaveOptions()
    {
        try
        {
            moved = false;
            Dictionary<string, object> o = new Dictionary<string, object>();
            o["x"] = Win.Left; o["y"] = Win.Top; o["w"] = Win.Width; o["h"] = Win.Height;
            o["top"] = onTop; o["locked"] = locked; o["ticker"] = tickerOn; o["mosaic"] = mosaicOn; o["section"] = section; o["scope"] = scope; o["read"] = read; o["sent"] = sent;
            Directory.CreateDirectory(Dir);
            File.WriteAllText(OptFile, new JavaScriptSerializer().Serialize(o), new UTF8Encoding(false));
        }
        catch (Exception) { }
    }

    // ---- puntina: fermo dov'è, con le stesse misure ----
    void ShowLock()
    {
        lockBtn.Content = locked ? "\uE841" : "\uE718";   // puntina piena o vuota
        lockBtn.SetResourceReference(Control.ForegroundProperty, locked ? "Accent" : "Soft");
        string tip = locked ? "Fissato sul desktop: clic per liberarlo" : "Fissa il widget sul desktop";
        lockBtn.ToolTip = tip;
        AutomationProperties.SetName(lockBtn, tip);
        head.Cursor = locked ? Cursors.Arrow : Cursors.SizeAll;
        WindowChrome.SetWindowChrome(Win, new WindowChrome { CaptionHeight = 0, GlassFrameThickness = new Thickness(0), CornerRadius = new CornerRadius(0), ResizeBorderThickness = new Thickness(locked ? 0 : 6) });
    }
    [StructLayout(LayoutKind.Sequential)] struct WindowPos { public IntPtr Hwnd, After; public int X, Y, W, H; public uint Flags; }
    // vale per ogni spostamento, anche con le scorciatoie di Windows
    IntPtr Messages(IntPtr h, int msg, IntPtr w, IntPtr l, ref bool handled)
    {
        if (msg == 0x46 && locked && !placing)    // WM_WINDOWPOSCHANGING
        {
            WindowPos p = (WindowPos)Marshal.PtrToStructure(l, typeof(WindowPos));
            p.Flags |= 0x1 | 0x2;                 // NOSIZE, NOMOVE
            Marshal.StructureToPtr(p, l, false);
        }
        return IntPtr.Zero;
    }

    // ---- posto tra le finestre: sul desktop, sotto i programmi, ma visibile quando si mostra il desktop (Win+D) ----
    delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int obj, int child, uint thread, uint time);
    WinEventProc onForeground;                    // tenuto qui: altrimenti verrebbe eliminato
    IntPtr hook, handle;
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc f, uint pid, uint tid, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int i, int v);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int v, int size);

    void Native()
    {
        handle = new WindowInteropHelper(Win).Handle;
        HwndSource.FromHwnd(handle).AddHook(Messages);
        Win.StateChanged += delegate { if (locked && Win.WindowState != WindowState.Normal) Win.WindowState = WindowState.Normal; };
        SetWindowLong(handle, -20, GetWindowLong(handle, -20) | 0x80);                    // TOOLWINDOW: fuori da Alt+Tab
        int round = 2;
        try { DwmSetWindowAttribute(handle, 33, ref round, 4); } catch (Exception) { }     // angoli arrotondati (Windows 11)
        onForeground = Foreground;
        hook = SetWinEventHook(3, 3, IntPtr.Zero, onForeground, 0, 0, 0);
        if (onTop) Place(-1);
    }
    void Place(int after) { SetWindowPos(handle, (IntPtr)after, 0, 0, 0, 0, 0x1 | 0x2 | 0x10); }
    void Foreground(IntPtr h, uint ev, IntPtr hwnd, int obj, int child, uint thread, uint time)
    {
        if (onTop || hwnd == IntPtr.Zero) return;
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == (uint)Process.GetCurrentProcess().Id) return;
        StringBuilder s = new StringBuilder(64);
        GetClassName(hwnd, s, 64);
        string cls = s.ToString();
        if (cls == "Progman" || cls == "WorkerW") Place(-1);
        else if (!cls.StartsWith("Shell_", StringComparison.Ordinal)) { Place(-2); Place(1); }
    }
    public void BringUp() { KeepOnScreen(); Place(-1); if (!onTop) Place(-2); Win.Activate(); }
}
