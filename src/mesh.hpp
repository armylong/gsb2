#pragma once

#include "plate_core.hpp"

#include <array>
#include <vector>

namespace plate {

struct SeamEdgeInfo {
  int node_a = -1;
  int node_b = -1;
  int tri_a = -1;
  int tri_b = -1;
  Vec2 midpoint{{0, 0}};
  double length = 0.0;
};

void build_rect_mesh(Mesh &mesh);

int locate_triangle(const Mesh &mesh, double x, double y, double &xi, double &eta,
                    double tol = 1e-9);

std::vector<SeamEdgeInfo> find_seam_edges(const Mesh &mesh);

bool point_in_region(const Region &r, double x, double y);
double polygon_area(const std::vector<Vec2> &poly);
Vec2 polygon_centroid(const std::vector<Vec2> &poly);

} // namespace plate
