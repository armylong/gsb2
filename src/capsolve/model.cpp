#include "capsolve/model.h"

#include <algorithm>
#include <cmath>
#include <set>
#include <stdexcept>

namespace capsolve {

namespace {

bool read_rect(const json::ValuePtr& v, Rect* r, std::string* error,
               const std::string& where) {
    if (!v || !v->is_array() || v->size() != 4) {
        if (error) *error = where + ": expected [x0,y0,x1,y1]";
        return false;
    }
    double vals[4];
    for (size_t i = 0; i < 4; ++i) {
        if (!v->at(i)->is_number()) {
            if (error) *error = where + ": rect entries must be numbers";
            return false;
        }
        vals[i] = v->at(i)->number;
    }
    r->x0 = vals[0];
    r->y0 = vals[1];
    r->x1 = vals[2];
    r->y1 = vals[3];
    if (!(r->x1 > r->x0) || !(r->y1 > r->y0)) {
        if (error) *error = where + ": rect must have positive extent";
        return false;
    }
    return true;
}

bool read_boundary(const json::ValuePtr& v, BoundaryCondition* b,
                   std::string* error, const std::string& where,
                   bool default_insulated = true) {
    if (!v || !v->is_object()) {
        if (error) *error = where + ": boundary must be an object";
        return false;
    }
    std::string kind = v->str_or("type", "insulated");
    if (kind == "insulated") {
        b->fixed = false;
        b->potential = 0.0;
        return true;
    }
    if (kind == "potential" || kind == "fixed") {
        if (!v->get("potential") || !v->get("potential")->is_number()) {
            if (error) *error = where + ": missing numeric 'potential'";
            return false;
        }
        b->fixed = true;
        b->potential = v->get("potential")->number;
        return true;
    }
    if (error) *error = where + ": unknown boundary type '" + kind + "'";
    return false;
}

}  // namespace

bool parse_problem(const json::ValuePtr& root, Problem* out, std::string* error) {
    auto fail = [&](const std::string& m) {
        if (error) *error = m;
        return false;
    };
    if (!root || !root->is_object()) return fail("root must be an object");

    std::string geom = root->str_or("geometry", "cartesian");
    if (geom == "cartesian") {
        out->geometry = GeometryType::Cartesian;
    } else if (geom == "polar" || geom == "cylindrical") {
        out->geometry = GeometryType::Polar;
    } else {
        return fail("unknown geometry '" + geom + "'");
    }

    out->vacuum_permittivity =
        root->num_or("vacuum_permittivity", out->vacuum_permittivity);

    auto domain = root->get("domain");
    if (out->geometry == GeometryType::Cartesian) {
        if (!domain) return fail("cartesian problem requires 'domain'");
        if (!domain->is_object()) return fail("'domain' must be an object");
        Rect d;
        if (!read_rect(domain->get("rect"), &d, error, "domain.rect")) return false;
        out->domain = d;
        out->background_eps_r = domain->num_or("eps_r", 1.0);
        if (!(out->background_eps_r > 0)) return fail("domain.eps_r must be > 0");

        auto bc = domain->get("boundary");
        if (bc) {
            if (!bc->is_object()) return fail("domain.boundary must be an object");
            if (bc->has("left") &&
                !read_boundary(bc->get("left"), &out->cartesian_boundary.left,
                               error, "domain.boundary.left"))
                return false;
            if (bc->has("right") &&
                !read_boundary(bc->get("right"), &out->cartesian_boundary.right,
                               error, "domain.boundary.right"))
                return false;
            if (bc->has("bottom") &&
                !read_boundary(bc->get("bottom"), &out->cartesian_boundary.bottom,
                               error, "domain.boundary.bottom"))
                return false;
            if (bc->has("top") &&
                !read_boundary(bc->get("top"), &out->cartesian_boundary.top,
                               error, "domain.boundary.top"))
                return false;
        }
    } else {
        if (!domain) return fail("polar problem requires 'domain'");
        if (!domain->is_object()) return fail("'domain' must be an object");
        out->polar_r0 = domain->num_req("r0");
        out->polar_r1 = domain->num_req("r1");
        if (!(out->polar_r0 >= 0) || !(out->polar_r1 > out->polar_r0))
            return fail("domain: require 0 <= r0 < r1");
        out->polar_background_eps_r = domain->num_or("eps_r", 1.0);
        if (!(out->polar_background_eps_r > 0))
            return fail("domain.eps_r must be > 0");
        auto bc = domain->get("boundary");
        if (bc) {
            if (!bc->is_object()) return fail("domain.boundary must be an object");
            if (bc->has("inner") &&
                !read_boundary(bc->get("inner"), &out->polar_boundary.inner, error,
                               "domain.boundary.inner"))
                return false;
            if (bc->has("outer") &&
                !read_boundary(bc->get("outer"), &out->polar_boundary.outer, error,
                               "domain.boundary.outer"))
                return false;
        }
    }

    auto regions = root->get("regions");
    if (regions) {
        if (!regions->is_array()) return fail("'regions' must be an array");
        for (size_t i = 0; i < regions->size(); ++i) {
            auto r = regions->at(i);
            if (!r->is_object())
                return fail("regions[" + std::to_string(i) + "] must be an object");
            MaterialRegion m;
            m.id = r->str_or("id", "region" + std::to_string(i));
            m.eps_r = r->num_req("eps_r");
            if (!(m.eps_r > 0))
                return fail("regions[" + std::to_string(i) + "].eps_r must be > 0");
            if (out->geometry == GeometryType::Cartesian) {
                if (!r->has("rect"))
                    return fail("regions[" + std::to_string(i) + "] requires rect");
                if (!read_rect(r->get("rect"), &m.rect, error,
                               "regions[" + std::to_string(i) + "].rect"))
                    return false;
                out->regions.push_back(m);
            } else {
                // Polar: each region is an annular layer [r0,r1].
                if (r->has("r0") && r->has("r1")) {
                    m.rect.x0 = r->num_req("r0");
                    m.rect.x1 = r->num_req("r1");
                    if (!(m.rect.x1 > m.rect.x0))
                        return fail("regions[" + std::to_string(i) + "]: require r0 < r1");
                    PolarLayer pl;
                    pl.r0 = m.rect.x0;
                    pl.r1 = m.rect.x1;
                    pl.eps_r = m.eps_r;
                    pl.id = m.id;
                    out->layers.push_back(pl);
                } else {
                    return fail("regions[" + std::to_string(i) +
                                "] requires r0 and r1");
                }
            }
        }
    }

    auto conductors = root->get("conductors");
    if (!conductors) return fail("problem requires 'conductors' array");
    if (!conductors->is_array()) return fail("'conductors' must be an array");
    std::set<std::string> ids;
    for (size_t i = 0; i < conductors->size(); ++i) {
        auto c = conductors->at(i);
        if (!c->is_object())
            return fail("conductors[" + std::to_string(i) + "] must be an object");
        Conductor con;
        con.id = c->str_or("id", "conductor" + std::to_string(i));
        if (!ids.insert(con.id).second)
            return fail("duplicate conductor id '" + con.id + "'");
        if (out->geometry == GeometryType::Cartesian) {
            if (!c->has("rect"))
                return fail("conductor '" + con.id + "' requires rect");
            if (!read_rect(c->get("rect"), &con.rect, error,
                           "conductor '" + con.id + "'.rect"))
                return false;
        } else {
            if (c->has("r0") && c->has("r1")) {
                con.r0 = c->num_req("r0");
                con.r1 = c->num_req("r1");
                if (!(con.r1 > con.r0))
                    return fail("conductor '" + con.id + "': require r0 < r1");
            } else {
                return fail("conductor '" + con.id + "' requires r0 and r1");
            }
        }
        std::string term = c->str_or("termination", "");
        if (term.empty()) {
            con.fixed = c->has("potential");
        } else if (term == "potential" || term == "fixed") {
            con.fixed = true;
        } else if (term == "floating") {
            con.fixed = false;
        } else {
            return fail("conductor '" + con.id +
                        "': unknown termination '" + term + "'");
        }
        if (con.fixed) {
            if (!c->has("potential") || !c->get("potential")->is_number())
                return fail("conductor '" + con.id +
                            "': fixed conductor requires numeric potential");
            con.potential = c->get("potential")->number;
        } else {
            if (c->has("charge")) {
                if (!c->get("charge")->is_number())
                    return fail("conductor '" + con.id +
                                "': charge must be a number");
                con.charge = c->get("charge")->number;
                con.charge_given = true;
            }
        }
        out->conductors.push_back(con);
    }

    auto mesh = root->get("mesh");
    if (mesh) {
        if (!mesh->is_object()) return fail("'mesh' must be an object");
        if (mesh->has("max_cell")) {
            out->mesh.has_max_cell = true;
            out->mesh.max_cell = mesh->num_req("max_cell");
            if (!(out->mesh.max_cell > 0))
                return fail("mesh.max_cell must be > 0");
        }
        if (mesh->has("nx")) {
            out->mesh.has_nx = true;
            out->mesh.nx = static_cast<int>(mesh->num_req("nx"));
            if (out->mesh.nx <= 0) return fail("mesh.nx must be positive");
        }
        if (mesh->has("ny")) {
            out->mesh.has_ny = true;
            out->mesh.ny = static_cast<int>(mesh->num_req("ny"));
            if (out->mesh.ny <= 0) return fail("mesh.ny must be positive");
        }
        if (mesh->has("nr")) {
            out->mesh.has_nr = true;
            out->mesh.nr = static_cast<int>(mesh->num_req("nr"));
            if (out->mesh.nr <= 0) return fail("mesh.nr must be positive");
        }
        if (mesh->has("ntheta")) {
            out->mesh.has_ntheta = true;
            out->mesh.ntheta = static_cast<int>(mesh->num_req("ntheta"));
            if (out->mesh.ntheta <= 0) return fail("mesh.ntheta must be positive");
        }
    }

    auto samples = root->get("samples");
    if (samples) {
        if (!samples->is_object()) return fail("'samples' must be an object");
        if (samples->has("points")) {
            out->samples.points = true;
            auto pts = samples->get("points");
            if (!pts->is_array()) return fail("samples.points must be an array");
            for (size_t i = 0; i < pts->size(); ++i) {
                auto p = pts->at(i);
                if (!p->is_array() || p->size() != 2 ||
                    !p->at(0)->is_number() || !p->at(1)->is_number())
                    return fail("samples.points entries must be [x,y]");
                out->samples.point_list.emplace_back(p->at(0)->number,
                                                     p->at(1)->number);
            }
        } else if (samples->has("grid")) {
            auto g = samples->get("grid");
            if (!g->is_object()) return fail("samples.grid must be an object");
            if (g->has("x") && g->has("y")) {
                out->samples.grid_cartesian = true;
                auto x = g->get("x");
                auto y = g->get("y");
                if (!x->is_array() || !y->is_array())
                    return fail("samples.grid.x/y must be arrays");
                if (x->size() < 3 || y->size() < 3)
                    return fail("samples.grid axis requires [start,stop,count]");
                out->samples.x0 = x->at(0)->number;
                out->samples.x1 = x->at(1)->number;
                out->samples.y0 = y->at(0)->number;
                out->samples.y1 = y->at(1)->number;
                out->samples.nx = static_cast<int>(x->at(2)->number);
                out->samples.ny = static_cast<int>(y->at(2)->number);
                if (out->samples.nx < 2 || out->samples.ny < 2)
                    return fail("samples.grid count must be >= 2");
            } else if (g->has("r") && g->has("theta")) {
                out->samples.grid_polar = true;
                auto r = g->get("r");
                auto t = g->get("theta");
                out->samples.r0 = r->at(0)->number;
                out->samples.r1 = r->at(1)->number;
                out->samples.theta0 = t->at(0)->number;
                out->samples.theta1 = t->at(1)->number;
                out->samples.nr = static_cast<int>(r->at(2)->number);
                out->samples.ntheta = static_cast<int>(t->at(2)->number);
                if (out->samples.nr < 2 || out->samples.ntheta < 2)
                    return fail("samples.grid count must be >= 2");
            } else {
                return fail("samples.grid requires x/y or r/theta axes");
            }
        } else {
            return fail("samples requires points or grid");
        }
    }

    std::sort(out->conductors.begin(), out->conductors.end(),
              [](const Conductor& a, const Conductor& b) { return a.id < b.id; });

    return true;
}

}  // namespace capsolve
