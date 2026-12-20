#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <dwmapi.h>
#include <d3d11.h>
#include <bcrypt.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <charconv>
#include <filesystem>
#include <iostream>
#include <fcntl.h>
#include <io.h>
#include <memory>
#include <stdexcept>
#include <string_view>

using namespace winrt;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;

namespace {
constexpr int maxWidth = 1024, maxHeight = 768;
constexpr std::string_view fixtureExe = "d1b845107dbbfef47c844fdc7f85041c5a73c03e34b97e178f055c134221b959";
constexpr std::string_view fixtureDll = "ae6fa1377aca1867ba34d022760881899195605d2b63cc289c5d0525e796263c";

void require(bool ok) { if (!ok) throw std::runtime_error("refused"); }

class Digest {
    static void destroy(void* value) { BCryptDestroyHash(value); }
    std::unique_ptr<void, decltype(&destroy)> hash{nullptr, destroy};
public:
    Digest() {
        BCRYPT_HASH_HANDLE value{};
        require(BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &value, nullptr, 0, nullptr, 0, 0) == 0);
        hash.reset(value);
    }
    void add(void const* bytes, ULONG length) {
        require(BCryptHashData(hash.get(), const_cast<PUCHAR>(static_cast<UCHAR const*>(bytes)), length, 0) == 0);
    }
    std::string finish() {
        std::array<UCHAR, 32> bytes{};
        require(BCryptFinishHash(hash.get(), bytes.data(), static_cast<ULONG>(bytes.size()), 0) == 0);
        std::string result;
        for (auto byte : bytes) {
            constexpr char hex[] = "0123456789abcdef";
            result += hex[byte >> 4];
            result += hex[byte & 15];
        }
        return result;
    }
};

handle pinFile(std::filesystem::path const& path, std::string_view pin) {
    HANDLE raw = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                             FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    require(raw != INVALID_HANDLE_VALUE);
    handle file{raw};
    BY_HANDLE_FILE_INFORMATION info{};
    require(GetFileInformationByHandle(file.get(), &info) &&
        !(info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) &&
        info.nFileSizeHigh == 0 && info.nFileSizeLow > 0 && info.nFileSizeLow <= 1024 * 1024);
    Digest digest;
    std::array<unsigned char, 8192> chunk{};
    DWORD remaining = info.nFileSizeLow;
    while (remaining) {
        DWORD bytes{};
        require(ReadFile(file.get(), chunk.data(), (std::min)(remaining, DWORD(chunk.size())), &bytes, nullptr) && bytes);
        digest.add(chunk.data(), bytes);
        remaining -= bytes;
    }
    require(digest.finish() == pin);
    return file;
}

struct Request {
    std::string nonce;
    DWORD pid;
    uint64_t creation, hwnd;
    DWORD session;
    uint64_t monitor;
    int x, y, width, height;
};

template<class T> T number(std::string_view token) {
    T value{};
    auto [end, error] = std::from_chars(token.data(), token.data() + token.size(), value);
    require(error == std::errc{} && end == token.data() + token.size() && value && token.front() != '0');
    return value;
}

int coordinate(std::string_view token) {
    int value{};
    auto [end, error] = std::from_chars(token.data(), token.data() + token.size(), value);
    require(error == std::errc{} && end == token.data() + token.size() && value >= -65536 && value <= 65536);
    return value;
}

Request readRequest() {
    std::array<char, 160> wire{};
    size_t length = 0;
    for (int c; (c = std::cin.get()) != '\n';) {
        require(c >= 32 && c <= 126 && length < wire.size());
        wire[length++] = static_cast<char>(c);
    }
    require(std::cin.get() == EOF);
    std::string_view line{wire.data(), length};
    std::array<std::string_view, 10> args{};
    for (size_t i = 0; i < args.size(); ++i) {
        auto split = line.find(' ');
        require((split == line.npos) == (i == args.size() - 1));
        args[i] = line.substr(0, split);
        if (split != line.npos) line.remove_prefix(split + 1);
    }
    require(args[0].size() == 32 && args[0].find_first_not_of("0123456789abcdef") == args[0].npos);
    const auto width = number<int>(args[8]), height = number<int>(args[9]);
    require(width <= maxWidth && height <= maxHeight);
    return {std::string(args[0]), number<DWORD>(args[1]), number<uint64_t>(args[2]),
        number<uint64_t>(args[3]), number<DWORD>(args[4]), number<uint64_t>(args[5]),
        coordinate(args[6]), coordinate(args[7]), width, height};
}

std::filesystem::path expectedFixture() {
    std::array<wchar_t, 32768> exe{};
    DWORD length = GetModuleFileNameW(nullptr, exe.data(), DWORD(exe.size()));
    require(length && length < exe.size());
    // The future protected stage must place this helper at its root and hold
    // its own integrity/ACL checks. Request data cannot supply any path.
    return std::filesystem::path(std::wstring_view(exe.data(), length)).parent_path() /
        L"VexNativeTestFixture" / L"VexNativeTestFixture.exe";
}

struct Snapshot {
    RECT rect{};
    HMONITOR monitor{};
};

Snapshot checkScope(Request const& request, HWND window, HANDLE process, std::wstring const& path) {
    DWORD owner{}, session{}, currentSession{}, cloaked{};
    FILETIME creation{}, exit{}, kernel{}, user{};
    std::array<wchar_t, 32768> actual{};
    DWORD size = DWORD(actual.size());
    require(window && window == GetForegroundWindow() &&
        GetWindowThreadProcessId(window, &owner) && owner == request.pid &&
        IsWindowVisible(window) && !IsIconic(window) &&
        DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked)) == S_OK && !cloaked &&
        ProcessIdToSessionId(owner, &session) && session == request.session &&
        WTSGetActiveConsoleSessionId() == session &&
        ProcessIdToSessionId(GetCurrentProcessId(), &currentSession) && currentSession == session &&
        WaitForSingleObject(process, 0) == WAIT_TIMEOUT &&
        GetProcessTimes(process, &creation, &exit, &kernel, &user) &&
        ((uint64_t(creation.dwHighDateTime) << 32) | creation.dwLowDateTime) == request.creation &&
        QueryFullProcessImageNameW(process, 0, actual.data(), &size) &&
        CompareStringOrdinal(path.c_str(), int(path.size()), actual.data(), int(size), TRUE) == CSTR_EQUAL);
    Snapshot result{};
    MONITORINFO info{sizeof(info)};
    result.monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONULL);
    require(result.monitor && GetMonitorInfoW(result.monitor, &info) &&
        DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &result.rect, sizeof(result.rect)) == S_OK);
    auto const& r = result.rect;
    require(r.right > r.left && r.bottom > r.top &&
        int64_t(r.right) - r.left <= maxWidth && int64_t(r.bottom) - r.top <= maxHeight &&
        r.left >= info.rcMonitor.left && r.top >= info.rcMonitor.top &&
        r.right <= info.rcMonitor.right && r.bottom <= info.rcMonitor.bottom);
    return result;
}

int64_t ticks100ns() {
    LARGE_INTEGER clock{}, rate{};
    require(QueryPerformanceCounter(&clock) && QueryPerformanceFrequency(&rate) && rate.QuadPart > 0);
    return static_cast<int64_t>(static_cast<double>(clock.QuadPart) * 10000000.0 / rate.QuadPart);
}

template<class Resource> void closeOnFailure(Resource const& resource) noexcept {
    if (resource) {
        try { resource.Close(); } catch (...) { }
    }
}

struct CaptureResources {
    Direct3D11CaptureFrame frame{nullptr};
    GraphicsCaptureSession session{nullptr};
    Direct3D11CaptureFramePool pool{nullptr};

    ~CaptureResources() {
        closeOnFailure(frame);
        closeOnFailure(session);
        closeOnFailure(pool);
    }
};

void capture(Request const& request) {
    require(SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) &&
        GraphicsCaptureSession::IsSupported());
    auto window = reinterpret_cast<HWND>(static_cast<uintptr_t>(request.hwnd));
    // Hold this process reference and both read-shared pins until completion.
    handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, request.pid)};
    require(static_cast<bool>(process));
    auto path = expectedFixture();
    auto before = checkScope(request, window, process.get(), path.native());
    require(reinterpret_cast<uintptr_t>(before.monitor) == request.monitor &&
        before.rect.left == request.x && before.rect.top == request.y &&
        int64_t(before.rect.right) - before.rect.left == request.width &&
        int64_t(before.rect.bottom) - before.rect.top == request.height);
    auto image = pinFile(path, fixtureExe);
    auto library = pinFile(path.parent_path() / L"VexNativeTestFixture.dll", fixtureDll);

    auto factory = get_activation_factory<GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
    GraphicsCaptureItem item{nullptr};
    check_hresult(factory->CreateForWindow(window, guid_of<GraphicsCaptureItem>(), put_abi(item)));
    auto closed = std::make_shared<std::atomic_bool>(false);
    auto closedEvent = item.Closed(auto_revoke, [closed](auto const&, auto const&) { *closed = true; });
    const auto size = item.Size();
    require(size.Width == before.rect.right - before.rect.left &&
            size.Height == before.rect.bottom - before.rect.top);

    com_ptr<ID3D11Device> device;
    com_ptr<ID3D11DeviceContext> context;
    check_hresult(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr,
        D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, context.put()));
    com_ptr<::IInspectable> inspectable;
    check_hresult(CreateDirect3D11DeviceFromDXGIDevice(device.as<IDXGIDevice>().get(), inspectable.put()));
    CaptureResources resources;
    auto& [frame, session, pool] = resources;
    pool = Direct3D11CaptureFramePool::CreateFreeThreaded(inspectable.as<IDirect3DDevice>(),
        DirectXPixelFormat::B8G8R8A8UIntNormalized, 1, size);
    session = pool.CreateCaptureSession(item);
    session.IsCursorCaptureEnabled(false);
    auto ready = checkScope(request, window, process.get(), path.native());
    require(!*closed && ready.monitor == before.monitor && EqualRect(&ready.rect, &before.rect));
    const auto started = ticks100ns();
    session.StartCapture();
    while (!frame && !*closed && ticks100ns() - started < 1'500'000) {
        frame = pool.TryGetNextFrame();
        if (!frame) Sleep(2);
    }
    require(static_cast<bool>(frame));
    const auto captured = frame.SystemRelativeTime().count();
    require(captured > started && captured <= ticks100ns() && captured - started < 1'500'000 &&
        frame.ContentSize().Width == size.Width && frame.ContentSize().Height == size.Height);
    auto access = frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
    com_ptr<ID3D11Texture2D> surface;
    check_hresult(access->GetInterface(__uuidof(ID3D11Texture2D), surface.put_void()));
    D3D11_TEXTURE2D_DESC descriptor{};
    surface->GetDesc(&descriptor);
    require(descriptor.Width == UINT(size.Width) && descriptor.Height == UINT(size.Height) &&
        descriptor.Format == DXGI_FORMAT_B8G8R8A8_UNORM && descriptor.ArraySize == 1 &&
        descriptor.MipLevels == 1 && descriptor.SampleDesc.Count == 1);
    descriptor.Usage = D3D11_USAGE_STAGING;
    descriptor.BindFlags = descriptor.MiscFlags = 0;
    descriptor.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    com_ptr<ID3D11Texture2D> staging;
    check_hresult(device->CreateTexture2D(&descriptor, nullptr, staging.put()));
    context->CopyResource(staging.get(), surface.get());
    D3D11_MAPPED_SUBRESOURCE mapped{};
    check_hresult(context->Map(staging.get(), 0, D3D11_MAP_READ, 0, &mapped));
    auto unmap = [context, staging](void*) { context->Unmap(staging.get(), 0); };
    std::unique_ptr<void, decltype(unmap)> rows{mapped.pData, unmap};
    const UINT rowBytes = UINT(size.Width) * 4;
    require(mapped.RowPitch >= rowBytes);
    Digest digest;
    for (int y = 0; y < size.Height; ++y)
        digest.add(static_cast<unsigned char const*>(rows.get()) + size_t(y) * mapped.RowPitch, rowBytes);
    auto hash = digest.finish();
    rows.reset();
    frame.Close();
    frame = nullptr;
    session.Close();
    session = nullptr;
    pool.Close();
    pool = nullptr;
    auto after = checkScope(request, window, process.get(), path.native());
    require(!*closed && before.monitor == after.monitor && EqualRect(&before.rect, &after.rect) &&
        ticks100ns() - started <= 5'000'000);
    // Output only a digest of the enrolled window surface. It conveys no
    // visibility, OCR, loaded-image, delivery, or qualification assertion.
    std::cout << "{\"source\":\"window-surface\",\"nonce\":\"" << request.nonce
              << "\",\"pid\":" << request.pid << ",\"creationFileTime\":\"" << request.creation
              << "\",\"hwnd\":\"" << request.hwnd << "\",\"windowsSession\":" << request.session
              << ",\"width\":" << size.Width << ",\"height\":" << size.Height
              << ",\"captureQpc100ns\":\"" << captured << "\",\"sha256\":\"" << hash << "\"}\n";
}
}

int main(int argc, char**) {
    try {
        require(argc == 1 && _setmode(_fileno(stdin), _O_BINARY) != -1 &&
                _setmode(_fileno(stdout), _O_BINARY) != -1);
        auto request = readRequest();
        require(SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32));
        init_apartment(apartment_type::multi_threaded);
        struct Apartment { ~Apartment() { uninit_apartment(); } } apartment;
        capture(request);
        return 0;
    } catch (...) {
        std::cerr << "Fixture window surface evidence refused.\n";
        return 1;
    }
}
