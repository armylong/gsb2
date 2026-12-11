#include "mesh.hpp"
#include "numerics.hpp"

#include <algorithm>
#include <cmath>
#include <map>
#include <unordered_map>

namespace plate {

namespace {

double cross2(const Vec2 &a, const Vec2 &b) {
  return a[0] * b[1] - a[1] * b[0];
}

Vec2 sub2(const Vec2 &a, const Vec2 &b) { return {a[0] - b[0], a[1] - b[1]}; }
double norm2(const Vec2 &a) { return std::hypot(a[0], a[1]); }
double dist2(const Vec2 &a, const Vec2 &b) { return norm2(sub2(a, b)); }

bool segment_intersection(const Vec2 &p1, const Vec2 &p2, const Vec2 &q1, const Vec2 &q2,
                          Vec2 &out) {
  Vec2 r = sub2(p2, p1);
  Vec2 s = sub2(q2, q1);
  double den = cross2(r, s);
  double scale = std::max({1.0, norm2(r), norm2(s)});
  if (std::abs(den) <= 1e-14 * scale * scale) return false;
  Vec2 qp = sub2(q1, p1);
  double t = cross2(qp, s) / den;
  double u = cross2(qp, r) / den;
  const double eps = 1e-10;
  if (t < -eps || t > 1.0 + eps || u < -eps || u > 1.0 + eps) return false;
  t = std::clamp(t, 0.0, 1.0);
  out = {p1[0] + t * r[0], p1[1] + t * r[1]};
  return true;
}

struct LoopPoint {
  int id;
  Vec2 p;
};

} // namespace

bool Region::contains(double x, double y) const {
  if (is_rect) {
    const double eps = 1e-12;
    return x >= std::min(x0, x1) - eps && x <= std::max(x0, x1) + eps &&
           y >= std::min(y0, y1) - eps && y <= std::max(y0, y1) + eps;
  }
  return point_in_region(*this, x, y);
}

double Region::area() const {
  if (is_rect) return std::abs((x1 - x0) * (y1 - y0));
  return polygon_area(polygon);
}

Vec2 Region::centroid() const {
  if (is_rect) return {{0.5 * (x0 + x1), 0.5 * (y0 + y1)}};
  return polygon_centroid(polygon);
}

double polygon_area(const std::vector<Vec2> &poly) {
  if (poly.size() < 3) return 0.0;
  double a = 0.0;
  for (size_t i = 0; i < poly.size(); ++i) {
    const auto &p = poly[i];
    const auto &q = poly[(i + 1) % poly.size()];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return 0.5 * std::abs(a);
}

Vec2 polygon_centroid(const std::vector<Vec2> &poly) {
  if (poly.empty()) return {{0, 0}};
  if (poly.size() == 1) return poly[0];
  double a2 = 0.0, cx = 0.0, cy = 0.0;
  for (size_t i = 0; i < poly.size(); ++i) {
    const auto &p = poly[i];
    const auto &q = poly[(i + 1) % poly.size()];
    double cr = p[0] * q[1] - q[0] * p[1];
    a2 += cr;
    cx += (p[0] + q[0]) * cr;
    cy += (p[1] + q[1]) * cr;
  }
  if (std::abs(a2) < 1e-18) return poly[0];
  a2 *= 0.5;
  return {{cx / (6.0 * a2), cy / (6.0 * a2)}};
}

bool point_in_region(const Region &r, double x, double y) {
  const auto &poly = r.polygon;
  bool inside = false;
  for (size_t i = 0, j = poly.size() - 1; i < poly.size(); j = i++) {
    double xi = poly[i][0], yi = poly[i][1];
    double xj = poly[j][0], yj = poly[j][1];
    bool intersect = ((yi > y) != (yj > y)) &&
                     (x < (xj - xi) * (y - yi) / (yj - yi + 1e-300) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

void build_rect_mesh(Mesh &m) {
  m.nodes.clear();
  m.triangles.clear();
  m.cell_triangles.assign(static_cast<size_t>(m.nx) * m.ny, {});

  std::map<std::pair<long long, long long>, int> key_to_id;
  auto add_node = [&](double x, double y) -> int {
    long long kx = std::llround(x * 1.0e8);
    long long ky = std::llround(y * 1.0e8);
    auto key = std::make_pair(kx, ky);
    auto it = key_to_id.find(key);
    if (it != key_to_id.end()) return it->second;
    int id = static_cast<int>(m.nodes.size());
    m.nodes.push_back({x, y});
    key_to_id.emplace(key, id);
    return id;
  };

  if (m.seam.present) {
    add_node(m.seam.a[0], m.seam.a[1]);
    add_node(m.seam.b[0], m.seam.b[1]);
  }

  auto add_triangle = [&](const std::array<int, 3> &ids, int cell) {
    std::array<int, 3> v = ids;
    const Node &a = m.nodes[v[0]];
    const Node &b = m.nodes[v[1]];
    const Node &c = m.nodes[v[2]];
    double area2 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (std::abs(area2) < 1e-18) return;
    if (area2 < 0) std::swap(v[1], v[2]);
    int tid = static_cast<int>(m.triangles.size());
    m.triangles.push_back({v, -1, cell});
    m.cell_triangles[static_cast<size_t>(cell)].push_back(tid);
  };

  auto add_fan = [&](const std::vector<int> &chain, int cell) {
    if (chain.size() < 3) return;
    for (size_t k = 1; k + 1 < chain.size(); ++k)
      add_triangle({chain[0], chain[k], chain[k + 1]}, cell);
  };

  const double hx = m.lx / m.nx;
  const double hy = m.ly / m.ny;
  const Vec2 sd = m.seam.present ? sub2(m.seam.b, m.seam.a) : Vec2{{0, 0}};
  const double slen = m.seam.present ? norm2(sd) : 0.0;

  for (int j = 0; j < m.ny; ++j) {
    for (int i = 0; i < m.nx; ++i) {
      int cell = j * m.nx + i;
      std::array<Vec2, 4> c = {{
          {m.ox + i * hx, m.oy + j * hy},
          {m.ox + (i + 1) * hx, m.oy + j * hy},
          {m.ox + (i + 1) * hx, m.oy + (j + 1) * hy},
          {m.ox + i * hx, m.oy + (j + 1) * hy}}};
      std::array<int, 4> cid{};
      for (int k = 0; k < 4; ++k) cid[k] = add_node(c[k][0], c[k][1]);

      std::vector<LoopPoint> loop;
      std::vector<int> crossing_ids;
      bool seam_on_edge = false;

      for (int e = 0; e < 4; ++e) {
        int e2 = (e + 1) % 4;
        loop.push_back({cid[e], c[e]});

        if (!m.seam.present) continue;
        Vec2 ed = sub2(c[e2], c[e]);
        double edlen = norm2(ed);
        double parallel = std::abs(cross2(sd, ed)) / std::max(1e-30, slen * edlen);
        double line_dist = std::abs(cross2(sub2(m.seam.a, c[e]), sd)) / std::max(1e-30, slen);
        if (parallel < 1e-9 && line_dist < 1e-8 * std::max(1.0, slen)) {
          seam_on_edge = true;
        }

        Vec2 hit;
        if (segment_intersection(m.seam.a, m.seam.b, c[e], c[e2], hit)) {
          int hid;
          double tol = 1e-8 * std::max(1.0, edlen);
          if (dist2(hit, c[e]) <= tol) hid = cid[e];
          else if (dist2(hit, c[e2]) <= tol) hid = cid[e2];
          else hid = add_node(hit[0], hit[1]);
          if (std::find(crossing_ids.begin(), crossing_ids.end(), hid) == crossing_ids.end())
            crossing_ids.push_back(hid);
          if (hid != cid[e] && hid != cid[e2]) {
            const Node &hn = m.nodes[hid];
            loop.push_back({hid, {hn.x, hn.y}});
          }
        }
      }

      if (seam_on_edge || crossing_ids.size() != 2) {
        add_triangle({cid[0], cid[1], cid[2]}, cell);
        add_triangle({cid[0], cid[2], cid[3]}, cell);
        continue;
      }

      int ia = -1, ib = -1;
      for (size_t k = 0; k < loop.size(); ++k) {
        if (loop[k].id == crossing_ids[0]) ia = static_cast<int>(k);
        if (loop[k].id == crossing_ids[1]) ib = static_cast<int>(k);
      }
      if (ia < 0 || ib < 0 || ia == ib) {
        add_triangle({cid[0], cid[1], cid[2]}, cell);
        add_triangle({cid[0], cid[2], cid[3]}, cell);
        continue;
      }

      std::vector<int> chain1, chain2;
      int k = ia;
      while (true) {
        chain1.push_back(loop[k].id);
        if (k == ib) break;
        k = (k + 1) % static_cast<int>(loop.size());
      }
      k = ib;
      while (true) {
        chain2.push_back(loop[k].id);
        if (k == ia) break;
        k = (k + 1) % static_cast<int>(loop.size());
      }
      add_fan(chain1, cell);
      add_fan(chain2, cell);
    }
  }
}

int locate_triangle(const Mesh &mesh, double x, double y, double &xi, double &eta,
                    double tol) {
  auto test = [&](int tid) -> bool {
    const Triangle &t = mesh.triangles[tid];
    std::array<Vec2, 3> p = {{{mesh.nodes[t.v[0]].x, mesh.nodes[t.v[0]].y},
                              {mesh.nodes[t.v[1]].x, mesh.nodes[t.v[1]].y},
                              {mesh.nodes[t.v[2]].x, mesh.nodes[t.v[2]].y}}};
    double a, b;
    if (!num::barycentric(p, x, y, a, b)) return false;
    double e = tol;
    if (a >= -e && b >= -e && a + b <= 1.0 + e) {
      xi = a;
      eta = b;
      return true;
    }
    return false;
  };

  int ci = static_cast<int>(std::floor((x - mesh.ox) / (mesh.lx / mesh.nx)));
  int cj = static_cast<int>(std::floor((y - mesh.oy) / (mesh.ly / mesh.ny)));
  ci = std::clamp(ci, 0, mesh.nx - 1);
  cj = std::clamp(cj, 0, mesh.ny - 1);

  // Search the Cartesian cell containing the point and its immediate
  // neighbours so points exactly on grid lines are not missed.
  for (int jj = std::max(0, cj - 1); jj <= std::min(mesh.ny - 1, cj + 1); ++jj) {
    for (int ii = std::max(0, ci - 1); ii <= std::min(mesh.nx - 1, ci + 1); ++ii) {
      for (int tid : mesh.cell_triangles[static_cast<size_t>(jj) * mesh.nx + ii])
        if (test(tid)) return tid;
    }
  }
  for (int tid = 0; tid < static_cast<int>(mesh.triangles.size()); ++tid)
    if (test(tid)) return tid;
  xi = eta = 0;
  return -1;
}

std::vector<SeamEdgeInfo> find_seam_edges(const Mesh &mesh) {
  std::map<std::pair<int, int>, std::vector<int>> edge_inc;
  for (int tid = 0; tid < static_cast<int>(mesh.triangles.size()); ++tid) {
    const auto &v = mesh.triangles[tid].v;
    for (int e = 0; e < 3; ++e) {
      int a = v[e], b = v[(e + 1) % 3];
      if (a > b) std::swap(a, b);
      edge_inc[{a, b}].push_back(tid);
    }
  }

  std::vector<SeamEdgeInfo> out;
  if (!mesh.seam.present) return out;
  Vec2 d = sub2(mesh.seam.b, mesh.seam.a);
  double len = norm2(d);
  for (const auto & [key, inc] : edge_inc) {
    if (inc.size() != 2) continue;
    const Node &na = mesh.nodes[key.first];
    const Node &nb = mesh.nodes[key.second];
    Vec2 pa{{na.x, na.y}}, pb{{nb.x, nb.y}};
    double da = std::abs(cross2(sub2(pa, mesh.seam.a), d)) / len;
    double db = std::abs(cross2(sub2(pb, mesh.seam.a), d)) / len;
    Vec2 mid{{0.5 * (na.x + nb.x), 0.5 * (na.y + nb.y)}};
    double tm = (mid[0] - mesh.seam.a[0]) * d[0] + (mid[1] - mesh.seam.a[1]) * d[1];
    tm /= len * len;
    if (da < 1e-7 * std::max(1.0, len) && db < 1e-7 * std::max(1.0, len) &&
        tm > -1e-7 && tm < 1.0 + 1e-7) {
      SeamEdgeInfo info;
      info.node_a = key.first;
      info.node_b = key.second;
      info.tri_a = inc[0];
      info.tri_b = inc[1];
      info.midpoint = mid;
      info.length = dist2(pa, pb);
      out.push_back(info);
    }
  }
  return out;
}

} // namespace plate
