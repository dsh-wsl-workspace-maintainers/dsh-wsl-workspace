// Read-only WSL metadata on an existing instance. See Microsoft's
// src/windows/service/inc/wslservice.idl at tags 2.5.8 through 3.0.5.
// The COM ABI is private. Use only with the matching versions and IID.
// This process handles exactly one poll and inherits the caller's identity.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Net.Sockets;
using System.Runtime.InteropServices;

internal static class ExistingGuest
{
    private const uint OpenExisting = 2;
    private const uint IgnoreClient = 4;

    [StructLayout(LayoutKind.Sequential)]
    struct ErrorInfo { public uint Flags; public ulong Context; public IntPtr Message, Warnings; public uint Pipe; }

    [StructLayout(LayoutKind.Sequential)]
    struct Std { public int In, InType, Out, OutType, Error, ErrorType; }

    [ComImport, Guid("38541BDC-F54F-4CEB-85D0-37F0F3D2617E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Session
    {
        void Slot0();
        void Slot1();
        void Slot2();
        [PreserveSig] int Lookup([MarshalAs(UnmanagedType.LPWStr)] string name, uint flags, ref ErrorInfo error, out Guid id);
        void Slot4();
        void Slot5();
        void Slot6();
        void Slot7();
        void Slot8();
        void Slot9();
        void Slot10();
        void Slot11();
        void Slot12();
        [PreserveSig] int Launch(ref Guid id, [MarshalAs(UnmanagedType.LPStr)] string exe, int count, IntPtr argv,
            [MarshalAs(UnmanagedType.LPWStr)] string cwd, IntPtr path, IntPtr env, int size, IntPtr user,
            short cols, short rows, int console, ref Std std, uint flags, out Guid distro, out Guid instance,
            out IntPtr proc, out IntPtr server, out IntPtr input, out IntPtr output, out IntPtr err,
            out IntPtr control, out IntPtr interop, ref ErrorInfo error);
    }

    [DllImport("ole32.dll")] static extern int CoInitializeSecurity(IntPtr sd, int services, IntPtr auth,
        IntPtr reserved, uint level, uint imp, IntPtr list, uint caps, IntPtr unused);
    [DllImport("Ws2_32.dll")] static extern int recv(IntPtr socket, byte[] buffer, int length, int flags);
    [DllImport("Ws2_32.dll")] static extern int send(IntPtr socket, byte[] buffer, int length, int flags);
    [DllImport("Ws2_32.dll")] static extern int shutdown(IntPtr socket, int mode);
    [DllImport("Ws2_32.dll")] static extern int closesocket(IntPtr socket);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr handle, out int code);

    // WSL1 duplicates the caller's three pipes. WSL2 uses their types and
    // returns sockets instead. Do not pass a console or a redirected file.
    static int StandardPipe(int id)
    {
        var handle = GetStdHandle(id);
        if (GetFileType(handle) != 3 /* FILE_TYPE_PIPE */) throw new IOException();
        return handle.ToInt32();
    }

    // No command, environment, user or script is accepted over stdin. Paths
    // are NUL-delimited data, including names containing quotes and newlines.
    const string Program = @"shopt -s dotglob nullglob
while IFS= read -r -d '' op && IFS= read -r -d '' path; do
  [[ $path == /* ]] || exit 2
  case ""$op"" in
    list|preview)
      if [[ -d $path ]]; then
        [[ -r $path && -x $path ]] || { printf 'error\0\0'; continue; }
        printf 'directory\0'
        for item in ""$path""/*; do
          kind=o
          if [[ $op == list ]]; then
            if [[ -L $item ]]; then kind=l
            elif [[ -d $item ]]; then kind=d
            elif [[ -f $item ]]; then kind=f; fi
          fi
          printf '%s%s\0' ""$kind"" ""${item##*/}""
        done
      elif [[ $op == preview && ( -e $path || -L $path ) ]]; then
        stamp=$(/usr/bin/stat -c '%y %z %s %i %f' -- ""$path"" 2>/dev/null) || { printf 'error\0\0'; continue; }
        printf 'file\0%s\0' ""$stamp""
      else printf 'missing\0'; fi;;
    stat)
      if [[ -L $path ]]; then printf 'link\0'
      elif [[ -d $path ]]; then printf 'directory\0'
      elif [[ -e $path ]]; then
        stamp=$(/usr/bin/stat -c '%y|%s' -- ""$path"" 2>/dev/null) || { printf 'error\0\0'; continue; }
        printf 'file\0%s\0' ""$stamp""
      else printf 'missing\0'; fi;;
    link)
      printf 'target\0'
      /usr/bin/realpath -ez -- ""$path"" 2>/dev/null || :;;
    *) exit 2;;
  esac
  printf '\0'
done";

    static int Main(string[] args)
    {
        if (args.Length != 1 || args[0].Length == 0 || !Environment.Is64BitProcess) return 1;
        try
        {
            // Packet privacy and impersonation of this caller by WSL service.
            if (CoInitializeSecurity(IntPtr.Zero, -1, IntPtr.Zero, IntPtr.Zero, 6, 3, IntPtr.Zero, 0, IntPtr.Zero) != 0) return 2;
            using (var init = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp)) { }
            var session = (Session)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("a9b7a1b9-0671-405c-95f1-e0612cb4ce7e")));
            Guid id, distro, instance;
            var error = new ErrorInfo();
            if (session.Lookup(args[0], 0, ref error, out id) != 0) return 3;
            var command = new[] { "/usr/bin/env", "-i", "LC_ALL=C", "TZ=UTC", "PATH=/usr/bin:/bin",
                "/bin/bash", "--noprofile", "--norc", "-c", Program.Replace("\r\n", "\n") };
            var argv = Marshal.AllocHGlobal(command.Length * IntPtr.Size);
            for (int j = 0; j < command.Length; j++)
                Marshal.WriteIntPtr(argv, j * IntPtr.Size, Marshal.StringToHGlobalAnsi(command[j]));
            var std = new Std {
                In = StandardPipe(-10), InType = 1,
                Out = StandardPipe(-11), OutType = 2,
                Error = StandardPipe(-12), ErrorType = 2
            };
            IntPtr proc, server, input, output, err, control, interop;
            int hr = session.Launch(ref id, command[0], command.Length, argv, "/", IntPtr.Zero, IntPtr.Zero, 0,
                IntPtr.Zero, 80, 24, 0, ref std, OpenExisting | IgnoreClient, out distro, out instance,
                out proc, out server, out input, out output, out err, out control, out interop, ref error);
            if (hr != 0) return hr == unchecked((int)0x80070490) ? 4 : 5;
            try
            {
                if (id != distro) return 6;
                if (proc != IntPtr.Zero && input == IntPtr.Zero && output == IntPtr.Zero)
                {
                    // WSL1 connects bash directly to the caller. Keep the
                    // bridge alive until EOF and propagate the guest exit.
                    int code;
                    return WaitForSingleObject(proc, uint.MaxValue) == 0 && GetExitCodeProcess(proc, out code) ? code : 7;
                }
                if (input == IntPtr.Zero || output == IntPtr.Zero) return 6;
                var writer = new Thread(() => Forward(input)) { IsBackground = true };
                writer.Start();
                using (var dst = Console.OpenStandardOutput())
                {
                    byte[] bytes = new byte[32768];
                    int size;
                    while ((size = recv(output, bytes, bytes.Length, 0)) > 0)
                    {
                        dst.Write(bytes, 0, size);
                        dst.Flush();
                    }
                    return size == 0 ? 0 : 7;
                }
            }
            finally
            {
                foreach (var fd in new[] { input, output, err, control, interop })
                    if (fd != IntPtr.Zero) closesocket(fd);
                foreach (var fd in new[] { proc, server }) if (fd != IntPtr.Zero) CloseHandle(fd);
            }
        }
        catch { return 8; }
    }

    static void Forward(IntPtr socket)
    {
        try
        {
            using (var src = Console.OpenStandardInput())
            {
                byte[] bytes = new byte[16384];
                int count;
                while ((count = src.Read(bytes, 0, bytes.Length)) > 0)
                {
                    while (count > 0)
                    {
                        int sent = send(socket, bytes, count, 0);
                        if (sent <= 0) return;
                        count -= sent;
                        if (count > 0) Buffer.BlockCopy(bytes, sent, bytes, 0, count);
                    }
                }
            }
        }
        catch (IOException) { }
        finally { shutdown(socket, 1); }
    }
}
