#pragma once

#include <array>
#include <cstddef>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

namespace plate {

using Json = nlohmann::json;
using Vec2 = std::array<double, 2>;
using Mat3 = std::array<double, 9>; // row-major

struct Node {
  double x = 0.0;
  double y = 0.0;
};

struct Triangle {
  std::array<int, 3> v{{-1, -1, -1}};
  int material = 0;
  int cell = -1;
};

struct Seam {
  bool present = false;
  Vec2 a{{0.0, 0.0}};
  Vec2 b{{1.0, 0.0}};
  int positiveMaterial = 0; // cross(d, p-a) > 0
  int negativeMaterial = 0;
};

struct Mesh {
  double ox = 0.0, oy = 0.0;
  double lx = 1.0, ly = 1.0;
  int nx = 16, ny = 16;
  std::vector<Node> nodes;
  std::vector<Triangle> triangles;
  std::vector<std::vector<int>> cell_triangles;
  Seam seam;

  int node_count() const { return static_cast<int>(nodes.size()); }
  int dof_count() const { return 3 * node_count(); }
};

struct OrthotropicMaterial {
  std::string name;
  bool has_d = false;
  Mat3 d{{0,0,0, 0,0,0, 0,0,0}}; // local/global bending matrix when has_d
  double angle_deg = 0.0;

  double e1 = 1.0, e2 = 1.0, g12 = 1.0, nu12 = 0.3;
  double thickness = 0.01;
  // Each ply is a full layer from bottom to top.  Empty means one homogeneous ply.
  struct Ply {
    double thickness = 0.01;
    double e1 = 1.0, e2 = 1.0, g12 = 1.0, nu12 = 0.3;
    double angle_deg = 0.0;
  };
  std::vector<Ply> plies;
  bool symmetric_pairs = false; // plies are half-pair entries auto-mirrored
};

struct Region {
  std::string name;
  std::string material; // used by material_regions
  bool is_rect = true;
  double x0 = 0, y0 = 0, x1 = 1, y1 = 1;
  std::vector<Vec2> polygon; // CCW for convex polygons
  bool contains(double x, double y) const;
  double area() const;
  Vec2 centroid() const; // x,y
};

struct Load {
  std::string id = "load";
  enum class Type { UniformRegion, Point, Sinusoidal, CosineX };
  Type type = Type::UniformRegion;
  double pressure = 1.0; // signed force per area along +w
  double force = 1.0;    // signed concentrated force along +w
  Vec2 point{{0.0, 0.0}};
  Region region;
  double amplitude = 1.0;
  double waves = 1.0; // multiplier of pi/L for CosineX
  double wave_x = 1.0; // sinusoidal product: x half-waves
  double wave_y = 1.0; // sinusoidal product: y half-waves
};

struct BoundarySegment {
  std::string edge; // bottom, top, left, right
  double u0 = 0.0, u1 = 1.0;
  std::string kind = "free"; // clamped, simple, free
};

struct OutputGrid {
  std::string directory;
  bool use_grid = true;
  int nx = 101;
  int ny = 101;
  std::vector<Vec2> points;
  std::string deflection_csv = "deflection.csv";
  std::string reactions_csv = "reactions.csv";
  std::string interface_csv = "interface_probes.csv";
  std::string summary_json = "summary.json";
  bool write_slopes = true;
  bool interface_check = true;
  int interface_samples = 201;
};

struct Model {
  std::string name = "plate";
  Mesh mesh;
  std::vector<OrthotropicMaterial> materials;
  std::vector<Region> regions;
  std::vector<Load> loads;
  std::vector<BoundarySegment> boundary;
  OutputGrid output;
  int mesh_nx = 48;
  int mesh_ny = 48;
  double tolerance = 1e-10;

  int material_index(const std::string &name) const;
  Mat3 global_D_for_triangle(const Triangle &t) const;
  std::vector<int> physical_fixed_dofs() const;
};

struct ReciprocitySpec {
  bool enabled = false;
  Region region_a;
  Region region_b;
  double total_force = 1.0;
  double tolerance = 1e-3;
  std::string output_json = "reciprocity.json";
};

struct SolveOptions {
  std::string output_dir;
  bool write_outputs = true;
  bool run_reciprocity = false;
  ReciprocitySpec reciprocity;
};

struct BalanceReport {
  double external_force = 0.0;
  double external_mx = 0.0;
  double external_my = 0.0;
  double abs_force_sum = 0.0;
  double reaction_force = 0.0;
  double reaction_mx = 0.0;
  double reaction_my = 0.0;
  double force_residual = 0.0;
  double moment_residual_x = 0.0;
  double moment_residual_y = 0.0;
  double force_relative_error = 0.0;
  bool balanced_for_free = true;
  std::string unbalanced_reason;
};

Json solve_model_file(const std::string &input_path, const SolveOptions &options = {});
Json run_reciprocity_file(const std::string &input_path, const std::string &output_dir);
int run_selftest();

} // namespace plate
