// io.cpp — CSV / VTK / minimal PNG output.
#include "io.hpp"

namespace rd {

void writeCsvTable(const std::string& path, const std::vector<std::string>& header,
                   const std::vector<std::vector<double>>& rows, int precision) {
    std::ofstream f(path);
    require(f.good(), "cannot write file: " + path);
    for (size_t c = 0; c < header.size(); ++c) {
        if (c) f << ",";
        f << header[c];
    }
    f << "\n";
    f << std::scientific << std::setprecision(precision);
    for (const auto& row : rows) {
        for (size_t c = 0; c < header.size(); ++c) {
            if (c) f << ",";
            if (c < row.size()) f << row[c];
        }
        f << "\n";
    }
}

void writeFieldCsv(const std::string& path, const Grid& g, const Vec& u, int ns,
                   const std::vector<std::string>& names) {
    std::ofstream f(path);
    require(f.good(), "cannot write file: " + path);
    f << "i,j,x,y";
    for (int s = 0; s < ns; ++s)
        f << "," << (s < static_cast<int>(names.size()) ? names[s] : ("u" + std::to_string(s)));
    f << "\n" << std::scientific << std::setprecision(10);
    for (int i = 0; i < g.nx; ++i) {
        for (int j = 0; j < g.ny; ++j) {
            int id = g.id(i, j);
            f << i << "," << j << "," << g.x(i) << "," << g.y(j);
            for (int s = 0; s < ns; ++s)
                f << "," << u[static_cast<size_t>(id) * ns + s];
            f << "\n";
        }
    }
}

void writeVtk(const std::string& path, const Grid& g,
             const std::vector<std::pair<std::string, const Vec*>>& fields) {
    std::ofstream f(path);
    require(f.good(), "cannot write file: " + path);
    f << "# vtk DataFile Version 3.0\n"
         "rd_solver structured grid output\n"
         "ASCII\n"
         "DATASET STRUCTURED_POINTS\n"
      << "DIMENSIONS " << g.nx << " " << g.ny << " 1\n"
      << "ORIGIN 0 0 0\n"
      << "SPACING " << g.hx << " " << g.hy << " 1\n"
      << "POINT_DATA " << g.nNodes() << "\n";
    f << std::scientific << std::setprecision(10);
    for (const auto& [name, field] : fields) {
        f << "SCALARS " << name << " double 1\nLOOKUP_TABLE default\n";
        // VTK orders points with x varying fastest: emit iy outer, ix inner.
        for (int j = 0; j < g.ny; ++j)
            for (int i = 0; i < g.nx; ++i)
                f << (*field)[g.id(i, j)] << "\n";
    }
}

// ---------------------------------------------------------------------------
// Minimal PNG writer (8-bit grayscale or RGB, uncompressed DEFLATE blocks).
// ---------------------------------------------------------------------------
namespace {

uint32_t crc32Byte(uint32_t crc, unsigned char b) {
    static uint32_t table[256];
    static bool init = false;
    if (!init) {
        for (uint32_t n = 0; n < 256; ++n) {
            uint32_t c = n;
            for (int k = 0; k < 8; ++k)
                c = (c & 1U) ? (0xEDB88320U ^ (c >> 1)) : (c >> 1);
            table[n] = c;
        }
        init = true;
    }
    return table[(crc ^ b) & 0xFFU] ^ (crc >> 8);
}

uint32_t crc32(const std::vector<unsigned char>& data) {
    uint32_t c = 0xFFFFFFFFU;
    for (unsigned char b : data) c = crc32Byte(c, b);
    return c ^ 0xFFFFFFFFU;
}

uint32_t adler32(const std::vector<unsigned char>& data) {
    constexpr uint32_t MOD = 65521U;
    uint32_t a = 1, b = 0;
    for (unsigned char x : data) {
        a = (a + x) % MOD;
        b = (b + a) % MOD;
    }
    return (b << 16) | a;
}

void appendChunk(std::vector<unsigned char>& out, const char type[4],
                 const std::vector<unsigned char>& data) {
    auto put32 = [&](uint32_t v) {
        out.push_back(static_cast<unsigned char>((v >> 24) & 0xFF));
        out.push_back(static_cast<unsigned char>((v >> 16) & 0xFF));
        out.push_back(static_cast<unsigned char>((v >> 8) & 0xFF));
        out.push_back(static_cast<unsigned char>(v & 0xFF));
    };
    put32(static_cast<uint32_t>(data.size()));
    size_t typePos = out.size();
    for (int k = 0; k < 4; ++k) out.push_back(static_cast<unsigned char>(type[k]));
    std::vector<unsigned char> crcBuf;
    crcBuf.reserve(4 + data.size());
    for (int k = 0; k < 4; ++k) crcBuf.push_back(static_cast<unsigned char>(type[k]));
    crcBuf.insert(crcBuf.end(), data.begin(), data.end());
    uint32_t crc = crc32(crcBuf);
    out.insert(out.end(), data.begin(), data.end());
    put32(crc);
    (void)typePos;
}

// Wrap raw scanline data in a zlib stream using stored (uncompressed) blocks.
std::vector<unsigned char> zlibStored(const std::vector<unsigned char>& raw) {
    std::vector<unsigned char> z;
    z.push_back(0x78); // zlib header, compression level default
    z.push_back(0x01); // no preset dictionary; fast compression flag
    size_t pos = 0;
    bool finalBlock = false;
    while (!finalBlock) {
        size_t chunk = std::min<size_t>(65535, raw.size() - pos);
        finalBlock = (pos + chunk == raw.size());
        z.push_back(finalBlock ? 0x01 : 0x00); // BFINAL + BTYPE=00 (stored)
        uint16_t len = static_cast<uint16_t>(chunk);
        z.push_back(static_cast<unsigned char>(len & 0xFF));
        z.push_back(static_cast<unsigned char>((len >> 8) & 0xFF));
        uint16_t nlen = static_cast<uint16_t>(~len);
        z.push_back(static_cast<unsigned char>(nlen & 0xFF));
        z.push_back(static_cast<unsigned char>((nlen >> 8) & 0xFF));
        z.insert(z.end(), raw.begin() + static_cast<ptrdiff_t>(pos),
                 raw.begin() + static_cast<ptrdiff_t>(pos + chunk));
        pos += chunk;
    }
    uint32_t ad = adler32(raw);
    z.push_back(static_cast<unsigned char>((ad >> 24) & 0xFF));
    z.push_back(static_cast<unsigned char>((ad >> 16) & 0xFF));
    z.push_back(static_cast<unsigned char>((ad >> 8) & 0xFF));
    z.push_back(static_cast<unsigned char>(ad & 0xFF));
    return z;
}

void writePngBytes(const std::string& path, int w, int h, int channels,
                   const std::vector<unsigned char>& pixelsTopDown) {
    std::ofstream f(path, std::ios::binary);
    require(f.good(), "cannot write PNG: " + path);
    const unsigned char sig[8] = {0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
    f.write(reinterpret_cast<const char*>(sig), 8);

    std::vector<unsigned char> ihdr(13, 0);
    auto putBE = [](std::vector<unsigned char>& b, size_t off, uint32_t v) {
        b[off + 0] = static_cast<unsigned char>((v >> 24) & 0xFF);
        b[off + 1] = static_cast<unsigned char>((v >> 16) & 0xFF);
        b[off + 2] = static_cast<unsigned char>((v >> 8) & 0xFF);
        b[off + 3] = static_cast<unsigned char>(v & 0xFF);
    };
    putBE(ihdr, 0, static_cast<uint32_t>(w));
    putBE(ihdr, 4, static_cast<uint32_t>(h));
    ihdr[8] = 8;                          // bit depth
    ihdr[9] = (channels == 1) ? 0 : 2;    // color type: gray / RGB
    ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    std::vector<unsigned char> chunk;
    appendChunk(chunk, "IHDR", ihdr);
    f.write(reinterpret_cast<const char*>(chunk.data()),
            static_cast<std::streamsize>(chunk.size()));

    // Add per-scanline filter byte 0.
    std::vector<unsigned char> raw;
    raw.reserve(static_cast<size_t>(h) * (1 + static_cast<size_t>(w) * channels));
    size_t rowBytes = static_cast<size_t>(w) * channels;
    for (int y = 0; y < h; ++y) {
        raw.push_back(0);
        const unsigned char* row = pixelsTopDown.data() + static_cast<size_t>(y) * rowBytes;
        raw.insert(raw.end(), row, row + rowBytes);
    }
    std::vector<unsigned char> idat = zlibStored(raw);
    chunk.clear();
    appendChunk(chunk, "IDAT", idat);
    f.write(reinterpret_cast<const char*>(chunk.data()),
            static_cast<std::streamsize>(chunk.size()));

    chunk.clear();
    appendChunk(chunk, "IEND", {});
    f.write(reinterpret_cast<const char*>(chunk.data()),
            static_cast<std::streamsize>(chunk.size()));
    require(f.good(), "error writing PNG: " + path);
}

} // namespace

void colormap(double t, unsigned char& r, unsigned char& g, unsigned char& b) {
    t = std::max(0.0, std::min(1.0, t));
    // Control points: black, deep blue, cyan, green, yellow, red, white.
    struct Stop { double p; unsigned char r, g, b; };
    static const Stop stops[] = {
        {0.00,   0,   0,   0},
        {0.15,   0,  20, 120},
        {0.35,   0, 140, 220},
        {0.55,  40, 220, 120},
        {0.75, 240, 230,  40},
        {0.90, 220,  60,  20},
        {1.00, 255, 255, 255}
    };
    for (int k = 0; k < 6; ++k) {
        if (t >= stops[k].p && t <= stops[k + 1].p) {
            double u = (t - stops[k].p) / (stops[k + 1].p - stops[k].p);
            r = static_cast<unsigned char>(stops[k].r + u * (stops[k + 1].r - stops[k].r));
            g = static_cast<unsigned char>(stops[k].g + u * (stops[k + 1].g - stops[k].g));
            b = static_cast<unsigned char>(stops[k].b + u * (stops[k + 1].b - stops[k].b));
            return;
        }
    }
    r = g = b = 255;
}

void writePngScalar(const std::string& path, const Grid& g, const Vec& f,
                    double vlo, double vhi) {
    int w = g.nx, h = g.ny;
    if (vhi <= vlo) {
        vlo = *std::min_element(f.begin(), f.end());
        vhi = *std::max_element(f.begin(), f.end());
        if (vhi - vlo < 1e-15) vhi = vlo + 1.0;
    }
    std::vector<unsigned char> pixels(static_cast<size_t>(w) * h * 3);
    // Emit top-down with physical y=Ly at the top (flip j).
    for (int jy = 0; jy < h; ++jy) {
        int j = h - 1 - jy;
        for (int ix = 0; ix < w; ++ix) {
            double v = (f[g.id(ix, j)] - vlo) / (vhi - vlo);
            unsigned char r, gg, b;
            colormap(v, r, gg, b);
            size_t p = (static_cast<size_t>(jy) * w + ix) * 3;
            pixels[p + 0] = r;
            pixels[p + 1] = gg;
            pixels[p + 2] = b;
        }
    }
    writePngBytes(path, w, h, 3, pixels);
}

void writePngRgb(const std::string& path, const Grid& g, const Vec& r,
                 const Vec& grn, const Vec& blu) {
    int w = g.nx, h = g.ny;
    std::vector<unsigned char> pixels(static_cast<size_t>(w) * h * 3);
    for (int jy = 0; jy < h; ++jy) {
        int j = h - 1 - jy;
        for (int ix = 0; ix < w; ++ix) {
            int id = g.id(ix, j);
            auto cl = [](double v) -> unsigned char {
                v = std::max(0.0, std::min(1.0, v));
                return static_cast<unsigned char>(v * 255.0 + 0.5);
            };
            size_t p = (static_cast<size_t>(jy) * w + ix) * 3;
            pixels[p + 0] = cl(r[id]);
            pixels[p + 1] = cl(grn[id]);
            pixels[p + 2] = cl(blu[id]);
        }
    }
    writePngBytes(path, w, h, 3, pixels);
}

} // namespace rd
