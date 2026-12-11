#include "segment.h"

#include <algorithm>
#include <cerrno>
#include <cstring>
#include <unordered_map>

#include "compress.h"

namespace lathebatch::detail {

namespace {
void write_all_fd(int fd, const uint8_t* p, size_t n) {
  size_t off = 0;
  while (off < n) {
    ssize_t r = ::write(fd, p + off, n - off);
    if (r < 0) {
      if (errno == EINTR) continue;
      throw StoreError(ErrorCode::Io, std::string("写段文件失败: ") + std::strerror(errno));
    }
    off += size_t(r);
  }
}

void pread_all(int fd, uint64_t offset, uint8_t* buf, size_t n) {
  size_t off = 0;
  while (off < n) {
    ssize_t r = ::pread(fd, buf + off, n - off, off_t(offset + off));
    if (r == 0) throw StoreError(ErrorCode::Corruption, "段文件读取意外 EOF");
    if (r < 0) {
      if (errno == EINTR) continue;
      throw StoreError(ErrorCode::Io, std::string("pread 段文件失败: ") + std::strerror(errno));
    }
    off += size_t(r);
  }
}
}  // namespace

std::vector<uint8_t> encode_index_block(const std::vector<IndexEntry>& entries) {
  ByteWriter w(entries.size() * 48 + 64);
  w.u32(uint32_t(entries.size()));
  for (const IndexEntry& e : entries) {
    w.u8(e.kind);
    w.str(e.key);
    w.u64(e.seq);
    w.u64(e.block_offset);
    w.u32(e.rec_offset);
    w.u32(e.rec_len);
    w.u32(uint32_t(e.meta.size()));
    w.bytes(e.meta.data(), e.meta.size());
  }
  return w.take();
}

bool decode_index_block(const uint8_t* data, size_t len, std::vector<IndexEntry>& out) {
  ByteReader r(data, len);
  uint32_t n = r.u32();
  if (!r.ok() || n > 10000000) return false;
  out.clear();
  out.reserve(n);
  for (uint32_t i = 0; i < n; ++i) {
    IndexEntry e;
    e.kind = r.u8();
    e.key = r.str();
    e.seq = r.u64();
    e.block_offset = r.u64();
    e.rec_offset = r.u32();
    e.rec_len = r.u32();
    uint32_t mlen = r.u32();
    const uint8_t* mp = r.take_bytes(mlen);
    if (!r.ok() || !mp) return false;
    e.meta.assign(mp, mp + mlen);
    out.push_back(std::move(e));
  }
  return r.ok();
}

Footer read_footer(int fd, uint64_t file_size) {
  if (file_size < kFooterSize) throw StoreError(ErrorCode::Corruption, "段文件过短，缺少尾页");
  uint8_t fb[kFooterSize];
  pread_all(fd, file_size - kFooterSize, fb, kFooterSize);
  if (std::memcmp(fb, kFooterMagic, 4) != 0)
    throw StoreError(ErrorCode::Corruption, "段尾页魔数错误（段损坏或未完成）");
  ByteReader r(fb, kFooterSize);
  r.u8(); r.u8(); r.u8(); r.u8();  // magic
  Footer f;
  f.index_block_offset = r.u64();
  f.index_block_total = r.u32();
  f.record_count = r.u64();
  f.max_seq = r.u64();
  uint32_t want_crc = r.u32();
  uint32_t got_crc = crc32_ieee(fb, kFooterSize - 4);
  if (!r.ok() || want_crc != got_crc)
    throw StoreError(ErrorCode::Corruption, "段尾页 CRC 不符");
  return f;
}

// ---------------- SegmentWriter ----------------
SegmentWriter::SegmentWriter(std::string path, uint32_t block_target_bytes)
    : path_(std::move(path)), block_target_(block_target_bytes) {
  fd_ = ::open(path_.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (fd_ < 0) throw StoreError(ErrorCode::Io, "无法创建段文件 " + path_ + ": " + std::strerror(errno));
}

SegmentWriter::~SegmentWriter() {
  if (fd_ >= 0) ::close(fd_);
}

void SegmentWriter::write_raw(const uint8_t* p, size_t n) {
  write_all_fd(fd_, p, n);
  file_pos_ += n;
}

void SegmentWriter::flush_block() {
  if (block_buf_.empty()) return;
  CompressedBlock cb = compress_block(block_buf_.data(), block_buf_.size());
  ByteWriter h;
  h.u32(uint32_t(block_buf_.size()));
  h.u32(uint32_t(cb.stored.size()));
  h.u32(crc32_ieee(block_buf_));
  h.u8(cb.codec);
  write_raw(h.buffer().data(), h.buffer().size());
  write_raw(cb.stored.data(), cb.stored.size());
  block_buf_.clear();
}

void SegmentWriter::add_record(const Record& rec, const std::vector<uint8_t>& meta) {
  std::vector<uint8_t> env = encode_record(rec);
  if (!block_buf_.empty() &&
      block_buf_.size() + 4 + env.size() > block_target_) {
    flush_block();
  }
  // 块缓冲未落盘期间 file_pos_ 一直指向本块头将来写入的位置；
  // flush_block() 后缓冲清空、file_pos_ 推进到下一块起点。
  uint64_t block_offset = file_pos_;
  uint32_t rec_offset = uint32_t(block_buf_.size() + 4);
  ByteWriter lenw;
  lenw.u32(uint32_t(env.size()));
  block_buf_.insert(block_buf_.end(), lenw.buffer().begin(), lenw.buffer().end());
  block_buf_.insert(block_buf_.end(), env.begin(), env.end());

  IndexEntry e;
  e.kind = rec.kind;
  e.key = rec.key;
  e.seq = rec.seq;
  e.block_offset = block_offset;
  e.rec_offset = rec_offset;
  e.rec_len = uint32_t(env.size());
  e.meta = meta;
  entries_.push_back(std::move(e));
  max_seq_ = std::max(max_seq_, rec.seq);
}

uint64_t SegmentWriter::finish() {
  flush_block();

  std::vector<uint8_t> index_payload = encode_index_block(entries_);
  CompressedBlock cb = compress_block(index_payload.data(), index_payload.size());
  uint64_t index_offset = file_pos_;
  ByteWriter h;
  h.u32(uint32_t(index_payload.size()));
  h.u32(uint32_t(cb.stored.size()));
  h.u32(crc32_ieee(index_payload));
  h.u8(cb.codec);
  write_raw(h.buffer().data(), h.buffer().size());
  write_raw(cb.stored.data(), cb.stored.size());
  uint32_t index_total = uint32_t(h.size() + cb.stored.size());

  ByteWriter footer;
  footer.bytes(kFooterMagic, 4);
  footer.u64(index_offset);
  footer.u32(index_total);
  footer.u64(entries_.size());
  footer.u64(max_seq_);
  std::vector<uint8_t> fb = footer.take();
  uint32_t crc = crc32_ieee(fb);
  ByteWriter fc;
  fc.u32(crc);
  fb.insert(fb.end(), fc.buffer().begin(), fc.buffer().end());
  write_raw(fb.data(), fb.size());

  fsync_fd(fd_);
  return file_pos_;
}

std::vector<uint8_t> read_entry_envelope(const std::string& path, const IndexEntry& entry) {
  int fd = ::open(path.c_str(), O_RDONLY);
  if (fd < 0) throw StoreError(ErrorCode::NotFound, "段文件无法打开: " + path);
  ScopeExit close_fd([fd] { ::close(fd); });

  uint8_t hdr[13];
  pread_all(fd, entry.block_offset, hdr, sizeof(hdr));
  ByteReader hr(hdr, sizeof(hdr));
  uint32_t uncomp_len = hr.u32();
  uint32_t stored_len = hr.u32();
  uint32_t want_crc = hr.u32();
  uint8_t codec = hr.u8();
  if (!hr.ok()) throw StoreError(ErrorCode::Corruption, "数据块头非法");
  std::vector<uint8_t> stored(stored_len);
  pread_all(fd, entry.block_offset + sizeof(hdr), stored.data(), stored.size());
  std::vector<uint8_t> block =
      decompress_block(codec, stored.data(), stored.size(), uncomp_len);
  if (crc32_ieee(block) != want_crc)
    throw StoreError(ErrorCode::Corruption, "数据块 CRC 不符（段损坏）");
  if (entry.rec_offset + entry.rec_len > block.size())
    throw StoreError(ErrorCode::Corruption, "记录位置越界（段索引损坏）");
  return std::vector<uint8_t>(block.begin() + entry.rec_offset,
                              block.begin() + entry.rec_offset + entry.rec_len);
}

std::vector<Record> scan_segment_records(const std::string& path,
                                         const std::vector<IndexEntry>& entries) {
  std::vector<Record> out;
  out.reserve(entries.size());
  int fd = ::open(path.c_str(), O_RDONLY);
  if (fd < 0) throw StoreError(ErrorCode::NotFound, "段文件无法打开: " + path);
  ScopeExit close_fd([fd] { ::close(fd); });
  // 同一数据块的索引项在 entries 中连续；按 block_offset 分组，每块只解压一次。
  size_t i = 0;
  while (i < entries.size()) {
    uint64_t block_off = entries[i].block_offset;
    size_t j = i;
    while (j < entries.size() && entries[j].block_offset == block_off) ++j;

    uint8_t hdr[13];
    pread_all(fd, block_off, hdr, sizeof(hdr));
    ByteReader hr(hdr, sizeof(hdr));
    uint32_t uncomp_len = hr.u32();
    uint32_t stored_len = hr.u32();
    uint32_t want_crc = hr.u32();
    uint8_t codec = hr.u8();
    if (!hr.ok()) throw StoreError(ErrorCode::Corruption, "数据块头非法");
    std::vector<uint8_t> stored(stored_len);
    pread_all(fd, block_off + sizeof(hdr), stored.data(), stored.size());
    std::vector<uint8_t> block =
        decompress_block(codec, stored.data(), stored.size(), uncomp_len);
    if (crc32_ieee(block) != want_crc)
      throw StoreError(ErrorCode::Corruption, "数据块 CRC 不符（段损坏）");
    for (size_t k = i; k < j; ++k) {
      const IndexEntry& e = entries[k];
      if (e.rec_offset + e.rec_len > block.size())
        throw StoreError(ErrorCode::Corruption, "记录位置越界（段索引损坏）");
      Record rec;
      if (!decode_record(block.data() + e.rec_offset, e.rec_len, rec))
        throw StoreError(ErrorCode::Corruption, "扫描时段记录信封解码失败: " + e.key);
      out.push_back(std::move(rec));
    }
    i = j;
  }
  return out;
}

// ---------------- SegmentReader ----------------
SegmentReader::SegmentReader(const std::string& path) : path_(path) {
  int fd = ::open(path_.c_str(), O_RDONLY);
  if (fd < 0) throw StoreError(ErrorCode::NotFound, "段文件不存在: " + path_);
  ScopeExit close_fd([fd] { ::close(fd); });
  struct stat st {};
  if (::fstat(fd, &st) != 0) throw StoreError(ErrorCode::Io, "fstat 段失败");
  Footer f = read_footer(fd, uint64_t(st.st_size));

  uint8_t hdr[13];
  pread_all(fd, f.index_block_offset, hdr, sizeof(hdr));
  ByteReader hr(hdr, sizeof(hdr));
  uint32_t uncomp_len = hr.u32();
  uint32_t stored_len = hr.u32();
  uint32_t want_crc = hr.u32();
  uint8_t codec = hr.u8();
  if (!hr.ok() || stored_len > 256u * 1024u * 1024u)
    throw StoreError(ErrorCode::Corruption, "索引块头非法");
  std::vector<uint8_t> stored(stored_len);
  pread_all(fd, f.index_block_offset + sizeof(hdr), stored.data(), stored.size());
  std::vector<uint8_t> index_bytes =
      decompress_block(codec, stored.data(), stored.size(), uncomp_len);
  if (crc32_ieee(index_bytes) != want_crc)
    throw StoreError(ErrorCode::Corruption, "索引块 CRC 不符");
  if (!decode_index_block(index_bytes.data(), index_bytes.size(), entries_))
    throw StoreError(ErrorCode::Corruption, "索引块解码失败");
  index_pos_.reserve(entries_.size() * 2);
  for (size_t i = 0; i < entries_.size(); ++i) index_pos_[entries_[i].key] = i;
}

const IndexEntry* SegmentReader::find(const std::string& key) const {
  auto it = index_pos_.find(key);
  if (it == index_pos_.end()) return nullptr;
  return &entries_[it->second];
}

std::vector<uint8_t> SegmentReader::read_envelope(const IndexEntry& entry) const {
  return read_entry_envelope(path_, entry);
}

bool SegmentReader::read_record(const std::string& key, Record& out) const {
  const IndexEntry* e = find(key);
  if (!e) return false;
  std::vector<uint8_t> env = read_envelope(*e);
  return decode_record_bytes(env, out);
}

}  // namespace lathebatch::detail
