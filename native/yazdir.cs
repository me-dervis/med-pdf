// Windows'un kendi yazdırma penceresini önizlemeyle açan küçük yardımcı. Belgeyi okumaz; sayfa görüntülerini
// MED-PDF'ten standart giriş/çıkış üzerinden ister, diske hiçbir şey yazmaz.
//   giriş : "<sahip pencere> <sayfa sayısı>\n", "<başlık>\n", her sayfa için "<en> <boy>\n" (punto)
//   istek : "SAYFA <sıra> <dpi>\n"   yanıt: 4 bayt uzunluk + JPEG (0: çizilemedi)
//   durum : "PENCERE" (yazdırma penceresi açıldı), ardından "TAMAM", "IPTAL" ya da "HATA <açıklama>"
// `--dosya <yol>`: pencere açmadan Microsoft Print to PDF ile dosyaya yazar (otomatik test).
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Windows.Forms;
using Windows.Foundation;
using Windows.Graphics.Printing;

[ComImport, Guid("c5435a42-8d43-4e7b-a68a-ef311e392087"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
interface IPrintManagerInterop {
  [return: MarshalAs(UnmanagedType.IInspectable)] object GetForWindow(IntPtr window, [In] ref Guid riid);
  [return: MarshalAs(UnmanagedType.IInspectable)] object ShowPrintUIForWindowAsync(IntPtr window, [In] ref Guid riid);
}
[ComImport, Guid("1b8efec4-3019-4c27-964e-367202156906"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPrintDocumentPackageTarget {
  void GetPackageTargetTypes(out uint count, out IntPtr types);
  [PreserveSig] int GetPackageTarget([In] ref Guid type, [In] ref Guid riid, out IntPtr target);
  void Cancel();
}
[ComImport, Guid("d2959bf7-b31b-4a3d-9600-712eb1335ba4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPrintDocumentPackageTargetFactory {
  IPrintDocumentPackageTarget CreateDocumentPackageTargetForPrintJob([MarshalAs(UnmanagedType.LPWStr)] string printer, [MarshalAs(UnmanagedType.LPWStr)] string job, System.Runtime.InteropServices.ComTypes.IStream output, System.Runtime.InteropServices.ComTypes.IStream ticket);
}
[ComImport, Guid("1a6dd0ad-1e2a-4e99-a5ba-91f17818290e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPrintPreviewDxgiPackageTarget {
  void SetJobPageCount(int type, uint count);
  void DrawPage(uint page, IntPtr surface, float dpiX, float dpiY);
  void InvalidatePreview();
}
[ComImport, Guid("0b31cc62-d7ec-4747-9d6e-f2537d870f2b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPrintPreviewPageCollection {
  void Paginate(uint current, [MarshalAs(UnmanagedType.IInspectable)] object options);
  void MakePage(uint page, float width, float height);
}
[ComImport, Guid("a96bb1db-172e-4667-82b5-ad97a252318f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPrintDocumentPageSource {
  IPrintPreviewPageCollection GetPreviewPageCollection(IPrintDocumentPackageTarget target);
  void MakeDocument([MarshalAs(UnmanagedType.IInspectable)] object options, IPrintDocumentPackageTarget target);
}

[StructLayout(LayoutKind.Sequential)] struct TexDesc { public uint W, H, Mips, Array, Format, Samples, Quality, Usage, Bind, Cpu, Misc; }
[StructLayout(LayoutKind.Sequential)] struct SubData { public IntPtr Data; public uint Pitch, Slice; }
[StructLayout(LayoutKind.Sequential)] struct RectF4 { public float L, T, R, B; }
[StructLayout(LayoutKind.Sequential)] struct SizeF2 { public float W, H; }
[StructLayout(LayoutKind.Sequential)] struct SizeU2 { public uint W, H; }
[StructLayout(LayoutKind.Sequential)] struct BitmapProps { public uint Format, Alpha; public float DpiX, DpiY; public uint Options; public IntPtr Color; }

/// Direct3D/Direct2D nesneleri; yalnızca gereken yöntemler, arayüz tablosundaki sıralarıyla.
static class Gpu {
  [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driver, IntPtr software, uint flags, IntPtr levels, uint n, uint sdk, out IntPtr device, IntPtr level, IntPtr context);
  [DllImport("d2d1.dll")] static extern int D2D1CreateFactory(int type, [In] ref Guid riid, IntPtr options, out IntPtr factory);
  [DllImport("ole32.dll")] static extern int CoCreateInstance([In] ref Guid clsid, IntPtr outer, uint ctx, [In] ref Guid riid, out IntPtr obj);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CreateTexture2D(IntPtr self, ref TexDesc desc, ref SubData data, out IntPtr texture);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int OneInOneOut(IntPtr self, IntPtr a, out IntPtr result);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int FlagOut(IntPtr self, int flag, out IntPtr result);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CreatePrintControl(IntPtr self, IntPtr wic, IntPtr target, IntPtr props, out IntPtr control);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CreateBitmap(IntPtr self, SizeU2 size, IntPtr data, uint pitch, ref BitmapProps props, out IntPtr bitmap);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Out(IntPtr self, out IntPtr result);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void In1(IntPtr self, IntPtr a);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void None(IntPtr self);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int EndDraw(IntPtr self, IntPtr a, IntPtr b);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Plain(IntPtr self);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void DrawBitmap(IntPtr self, IntPtr bitmap, ref RectF4 dest, float opacity, int mode, IntPtr source);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int AddPage(IntPtr self, IntPtr list, SizeF2 size, IntPtr ticket, IntPtr a, IntPtr b);

  static T M<T>(IntPtr obj, int slot) { return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj), slot * IntPtr.Size), typeof(T)); }
  static void Ok(int hr) { Marshal.ThrowExceptionForHR(hr); }
  static IntPtr Query(IntPtr obj, string iid) { Guid g = new Guid(iid); IntPtr r; Ok(Marshal.QueryInterface(obj, ref g, out r)); return r; }
  static void Free(IntPtr p) { if (p != IntPtr.Zero) Marshal.Release(p); }

  static IntPtr device;
  static IntPtr Device() {
    if (device == IntPtr.Zero && D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out device, IntPtr.Zero, IntPtr.Zero) < 0)
      Ok(D3D11CreateDevice(IntPtr.Zero, 5, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out device, IntPtr.Zero, IntPtr.Zero)); // ekran kartı yoksa yazılımla
    return device;
  }
  /// Görüntüyü önizlemenin istediği yüzeye koyar.
  public static void WithSurface(Bitmap b, Action<IntPtr> use) {
    BitmapData d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
    IntPtr tex = IntPtr.Zero, surface = IntPtr.Zero;
    try {
      TexDesc t = new TexDesc { W = (uint)b.Width, H = (uint)b.Height, Mips = 1, Array = 1, Format = 87, Samples = 1, Bind = 0x28 };
      SubData s = new SubData { Data = d.Scan0, Pitch = (uint)d.Stride };
      Ok(M<CreateTexture2D>(Device(), 5)(device, ref t, ref s, out tex));
      surface = Query(tex, "cafcb56c-6ac3-4889-bf47-9e23bbd260ec");
      use(surface);
    } finally { b.UnlockBits(d); Free(surface); Free(tex); }
  }
  /// Sayfaları yazdırma işine ekler. `page` görüntüyü ve kâğıttaki yerini (1/96 inç) verir.
  public static void Print(IntPtr target, int count, Func<int, Sheet> page) {
    IntPtr dxgi = IntPtr.Zero, factory = IntPtr.Zero, d2d = IntPtr.Zero, dc = IntPtr.Zero, wic = IntPtr.Zero, control = IntPtr.Zero;
    try {
      dxgi = Query(Device(), "54ec77fa-1377-44e6-8c32-88fd5f44c84c");
      Guid f1 = new Guid("bb12d362-daee-4b9a-aa1d-14ba401cfa1f");
      Ok(D2D1CreateFactory(1, ref f1, IntPtr.Zero, out factory));
      Ok(M<OneInOneOut>(factory, 17)(factory, dxgi, out d2d));
      Ok(M<FlagOut>(d2d, 4)(d2d, 0, out dc));
      Guid cls = new Guid("cacaf262-9370-4615-a13b-9f5539da4c0a"), iw = new Guid("ec5ec8a9-c395-4314-9c77-54d7a935ff70");
      Ok(CoCreateInstance(ref cls, IntPtr.Zero, 1, ref iw, out wic));
      Ok(M<CreatePrintControl>(d2d, 5)(d2d, wic, target, IntPtr.Zero, out control));
      for (int i = 0; i < count; i++) using (Sheet s = page(i)) {
        IntPtr list = IntPtr.Zero, bmp = IntPtr.Zero;
        BitmapData d = s.Image.LockBits(new Rectangle(0, 0, s.Image.Width, s.Image.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
        try {
          BitmapProps p = new BitmapProps { Format = 87, Alpha = 1, DpiX = 96, DpiY = 96 };
          Ok(M<CreateBitmap>(dc, 57)(dc, new SizeU2 { W = (uint)s.Image.Width, H = (uint)s.Image.Height }, d.Scan0, (uint)d.Stride, ref p, out bmp));
          Ok(M<Out>(dc, 67)(dc, out list));
          M<In1>(dc, 74)(dc, list);
          M<None>(dc, 48)(dc);
          RectF4 r = new RectF4 { L = s.Place.Left, T = s.Place.Top, R = s.Place.Right, B = s.Place.Bottom };
          M<DrawBitmap>(dc, 26)(dc, bmp, ref r, 1, 1, IntPtr.Zero);
          Ok(M<EndDraw>(dc, 49)(dc, IntPtr.Zero, IntPtr.Zero));
          Ok(M<Plain>(list, 5)(list));
          Ok(M<AddPage>(control, 3)(control, list, new SizeF2 { W = s.Paper.Width, H = s.Paper.Height }, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero));
        } finally { M<In1>(dc, 74)(dc, IntPtr.Zero); s.Image.UnlockBits(d); Free(bmp); Free(list); }
      }
      Ok(M<Plain>(control, 4)(control));
    } finally { Free(control); Free(wic); Free(dc); Free(d2d); Free(factory); Free(dxgi); }
  }
}

sealed class Sheet : IDisposable {
  public Bitmap Image; public RectangleF Place; public SizeF Paper;
  public void Dispose() { Image.Dispose(); }
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class Source : IPrintDocumentSource, IPrintDocumentPageSource, IPrintPreviewPageCollection {
  readonly SizeF[] pages;
  readonly Func<int, int, Bitmap> render;
  IPrintPreviewDxgiPackageTarget preview;
  List<int> chosen = new List<int>();
  SizeF paper = new SizeF(794, 1123);
  public Exception Failure;
  internal Source(SizeF[] pages, Func<int, int, Bitmap> render) { this.pages = pages; this.render = render; }

  void Read(object options) {
    if (options == null) { chosen.Clear(); for (int i = 0; i < pages.Length; i++) chosen.Add(i); return; }
    PrintTaskOptions o = (PrintTaskOptions)options;
    PrintPageDescription d = o.GetPageDescription(1);
    if (d.PageSize.Width > 0 && d.PageSize.Height > 0) paper = new SizeF((float)d.PageSize.Width, (float)d.PageSize.Height);
    List<int> all = new List<int>();
    foreach (PrintPageRange r in o.CustomPageRanges)
      for (int p = Math.Max(1, r.FirstPageNumber); p <= Math.Min(pages.Length, r.LastPageNumber); p++) all.Add(p - 1);
    if (all.Count == 0) for (int i = 0; i < pages.Length; i++) all.Add(i);
    chosen = all;
  }
  /// Kâğıda sığan sayfa gerçek boyutunda, büyük olan küçültülerek ortalanır; yan duran sayfa kâğıda göre döner.
  Sheet Lay(int index, int dpi) {
    SizeF s = new SizeF(pages[index].Width * 96 / 72, pages[index].Height * 96 / 72);
    Bitmap b = render(index, dpi);
    if (s.Width > s.Height != paper.Width > paper.Height && Math.Abs(s.Width - s.Height) > 1) { b.RotateFlip(RotateFlipType.Rotate270FlipNone); s = new SizeF(s.Height, s.Width); }
    float k = Math.Min(1, Math.Min(paper.Width / s.Width, paper.Height / s.Height));
    float w = s.Width * k, h = s.Height * k;
    return new Sheet { Image = b, Paper = paper, Place = new RectangleF((paper.Width - w) / 2, (paper.Height - h) / 2, w, h) };
  }
  void Guard(Action a) { try { a(); } catch (Exception e) { Program.Log(e.ToString()); if (Failure == null) Failure = e; throw; } }

  IPrintPreviewPageCollection IPrintDocumentPageSource.GetPreviewPageCollection(IPrintDocumentPackageTarget target) {
    Guard(delegate {
      Guid iid = typeof(IPrintPreviewDxgiPackageTarget).GUID; IntPtr p = IntPtr.Zero; uint n; IntPtr types;
      target.GetPackageTargetTypes(out n, out types);
      int hr = -1;
      for (int i = 0; i < n && hr < 0; i++) {
        Guid g = (Guid)Marshal.PtrToStructure(IntPtr.Add(types, i * 16), typeof(Guid));
        Program.Log("onizleme hedefi " + g);
        hr = target.GetPackageTarget(ref g, ref iid, out p);
      }
      Marshal.FreeCoTaskMem(types);
      Marshal.ThrowExceptionForHR(hr);
      preview = (IPrintPreviewDxgiPackageTarget)Marshal.GetObjectForIUnknown(p);
      Marshal.Release(p);
    });
    return this;
  }
  void IPrintPreviewPageCollection.Paginate(uint current, object options) {
    Guard(delegate { Read(options); Program.Log("sayfalama " + chosen.Count + " kagit " + paper); preview.SetJobPageCount(0, (uint)chosen.Count); preview.InvalidatePreview(); });
  }
  void IPrintPreviewPageCollection.MakePage(uint page, float width, float height) {
    Guard(delegate {
      if (page == uint.MaxValue || page == 0) page = 1;
      if (page > chosen.Count) return;
      Program.Log("onizleme sayfasi " + page + " " + width + "x" + height);
      float k = width / paper.Width;
      using (Sheet s = Lay(chosen[(int)page - 1], (int)Math.Max(48, Math.Min(200, Math.Ceiling(96 * k * 1.25)))))
      using (Bitmap b = new Bitmap(Math.Max(1, (int)Math.Round(width)), Math.Max(1, (int)Math.Round(height)), PixelFormat.Format32bppPArgb)) {
        using (Graphics g = Graphics.FromImage(b)) {
          g.Clear(Color.White); g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.DrawImage(s.Image, new RectangleF(s.Place.X * k, s.Place.Y * k, s.Place.Width * k, s.Place.Height * k));
        }
        Gpu.WithSurface(b, delegate(IntPtr surface) { preview.DrawPage(page, surface, 96, 96); });
      }
    });
  }
  void IPrintDocumentPageSource.MakeDocument(object options, IPrintDocumentPackageTarget target) {
    Guard(delegate {
      Read(options);
      Program.Log("yazdirma " + chosen.Count);
      IntPtr p = Marshal.GetComInterfaceForObject(target, typeof(IPrintDocumentPackageTarget));
      try { Gpu.Print(p, chosen.Count, delegate(int i) { return Lay(chosen[i], 200); }); } finally { Marshal.Release(p); }
    });
  }
}

sealed class Owner : IWin32Window { public IntPtr Handle { get; set; } }

static class Program {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Box r);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  struct Box { public int L, T, R, B; }
  static readonly object pipe = new object();
  static Stream input, output;
  static readonly bool verbose = Environment.GetEnvironmentVariable("MEDPDF_YAZDIR_GUNLUK") == "1";
  public static void Log(string s) { if (verbose) Console.Error.WriteLine(s); }

  static string Line() {
    List<byte> b = new List<byte>();
    for (int c; (c = input.ReadByte()) != '\n';) { if (c < 0) throw new EndOfStreamException(); b.Add((byte)c); }
    return Encoding.UTF8.GetString(b.ToArray()).TrimEnd('\r');
  }
  static void Say(string s) { byte[] b = Encoding.UTF8.GetBytes(s.Replace('\n', ' ').Replace('\r', ' ') + "\n"); output.Write(b, 0, b.Length); output.Flush(); }
  static byte[] Take(int n) { byte[] b = new byte[n]; for (int at = 0; at < n;) { int k = input.Read(b, at, n - at); if (k <= 0) throw new EndOfStreamException(); at += k; } return b; }
  static Bitmap Render(int page, int dpi) {
    byte[] jpg;
    lock (pipe) { Say("SAYFA " + page + " " + dpi); int n = BitConverter.ToInt32(Take(4), 0); if (n <= 0) throw new InvalidOperationException("Sayfa " + (page + 1) + " çizilemedi"); jpg = Take(n); }
    using (MemoryStream m = new MemoryStream(jpg)) using (Image i = Image.FromStream(m)) {
      Bitmap b = new Bitmap(i.Width, i.Height, PixelFormat.Format32bppPArgb);
      using (Graphics g = Graphics.FromImage(b)) g.DrawImage(i, 0, 0, i.Width, i.Height);
      return b;
    }
  }

  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, PreserveSig = false)] static extern void SHCreateStreamOnFileW(string file, uint mode, out System.Runtime.InteropServices.ComTypes.IStream stream);
  static string ToFile(string file, string title, SizeF[] pages) {
    System.Runtime.InteropServices.ComTypes.IStream stream;
    SHCreateStreamOnFileW(file, 0x1001, out stream);
    IPrintDocumentPackageTargetFactory f = (IPrintDocumentPackageTargetFactory)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("348ef17d-6c81-4982-92b4-ee188a43867a")));
    ((IPrintDocumentPageSource)new Source(pages, Render)).MakeDocument(null, f.CreateDocumentPackageTargetForPrintJob("Microsoft Print to PDF", title, stream, null));
    Marshal.ReleaseComObject(stream);
    return "TAMAM";
  }

  [STAThread] static int Main(string[] args) {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    input = Console.OpenStandardInput(); output = Console.OpenStandardOutput();
    try {
      string[] head = Line().Split(' ');
      IntPtr owner = new IntPtr(long.Parse(head[0], CultureInfo.InvariantCulture));
      string title = Line();
      SizeF[] pages = new SizeF[int.Parse(head[1], CultureInfo.InvariantCulture)];
      for (int i = 0; i < pages.Length; i++) { string[] p = Line().Split(' '); pages[i] = new SizeF(float.Parse(p[0], CultureInfo.InvariantCulture), float.Parse(p[1], CultureInfo.InvariantCulture)); }
      Say(args.Length == 2 && args[0] == "--dosya" ? ToFile(args[1], title, pages) : Run(owner, title, pages));
      return 0;
    } catch (Exception e) { Log(e.ToString()); Say("HATA " + e.Message); return 1; }
  }

  static string Run(IntPtr owner, string title, SizeF[] pages) {
    string result = "IPTAL";
    Source source = new Source(pages, Render);
    // Windows yazdırma penceresini yalnızca çağıran sürecin kendi penceresine bağlar: MED-PDF'in üstünde duran görünmez bir pencere.
    Form form = new Form { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false, StartPosition = FormStartPosition.Manual, Opacity = 0, Text = "MED-PDF" };
    Box r;
    if (IsWindow(owner) && GetWindowRect(owner, out r)) form.Bounds = new Rectangle(r.L, r.T, r.R - r.L, r.B - r.T); else form.StartPosition = FormStartPosition.CenterScreen;
    form.Shown += delegate {
      try {
        SetForegroundWindow(form.Handle);
        IPrintManagerInterop interop = (IPrintManagerInterop)WindowsRuntimeMarshal.GetActivationFactory(typeof(PrintManager));
        Guid im = new Guid("ff2a9694-8c99-44fd-ae4a-19d9aa9a0f0a"), ib = typeof(IAsyncOperation<bool>).GUID;
        PrintManager manager = (PrintManager)interop.GetForWindow(form.Handle, ref im);
        manager.PrintTaskRequested += delegate(PrintManager m, PrintTaskRequestedEventArgs a) {
          PrintTask task = a.Request.CreatePrintTask(title, delegate(PrintTaskSourceRequestedArgs s) { s.SetSource(source); });
          task.Options.Orientation = pages[0].Width > pages[0].Height ? PrintOrientation.Landscape : PrintOrientation.Portrait;
          IList<string> shown = task.Options.DisplayedOptions;
          shown.Clear();
          foreach (string o in new[] { StandardPrintTaskOptions.Copies, StandardPrintTaskOptions.CustomPageRanges, StandardPrintTaskOptions.Orientation, StandardPrintTaskOptions.Duplex, StandardPrintTaskOptions.ColorMode, StandardPrintTaskOptions.Collation, StandardPrintTaskOptions.MediaSize, StandardPrintTaskOptions.InputBin }) shown.Add(o);
          task.Options.PageRangeOptions.AllowAllPages = true; task.Options.PageRangeOptions.AllowCustomSetOfPages = true; task.Options.PageRangeOptions.AllowCurrentPage = false;
          task.Completed += delegate(PrintTask t, PrintTaskCompletedEventArgs c) {
            Log("bitti " + c.Completion);
            if (c.Completion == PrintTaskCompletion.Submitted) result = "TAMAM";
            else if (c.Completion == PrintTaskCompletion.Failed) result = "HATA " + (source.Failure == null ? "Yazıcı işi kabul etmedi" : source.Failure.Message);
            form.BeginInvoke((Action)form.Close);
          };
        };
        IAsyncOperation<bool> op = (IAsyncOperation<bool>)interop.ShowPrintUIForWindowAsync(form.Handle, ref ib);
        op.Completed = delegate(IAsyncOperation<bool> o, AsyncStatus st) {
          Log("pencere " + st);
          if (st == AsyncStatus.Completed && o.GetResults()) { lock (pipe) Say("PENCERE"); return; }
          result = "HATA " + (st == AsyncStatus.Error ? o.ErrorCode.Message : "Yazdırma penceresi açılamadı");
          form.BeginInvoke((Action)form.Close);
        };
      } catch (Exception e) { Log(e.ToString()); result = "HATA " + e.Message; form.Close(); }
    };
    form.FormClosed += delegate { Application.ExitThread(); };
    if (IsWindow(owner)) form.Show(new Owner { Handle = owner }); else form.Show();
    Application.Run();
    return result;
  }
}
