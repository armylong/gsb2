#include "ew/operator.h"

#include <algorithm>
#include <cmath>

#include "ew/common.h"

namespace ew {

Operator::Operator(const Mesh& mesh)
    : mesh_(mesh), gll_(mesh.gll()), np_(mesh.nodesPerDir()), nloc_(mesh.nloc()) {}

void Operator::kernel(const std::vector<double>& ux, const std::vector<double>& uz,
                      const std::vector<double>* fx, const std::vector<double>* fz,
                      std::vector<double>& outx, std::vector<double>& outz,
                      std::vector<double>* elemEnergy) const {
  const std::vector<Element>& elems = mesh_.elements();
  const auto& mass = mesh_.mass();
  const int local = nloc_;
  const std::size_t nn = ux.size();
  // Accumulate into local buffers so the output may alias the input (the
  // solver reuses the acceleration arrays in place).
  std::vector<double> accx(nn, 0.0), accz(nn, 0.0);
  if (elemEnergy) elemEnergy->assign(elems.size(), 0.0);

  // Per-point scratch buffers.
  std::vector<double> ulx(local), ulz(local);
  std::vector<double> dxi_x(local), dzeta_x(local), dxi_z(local), dzeta_z(local);
  std::vector<double> sxx(local), szz(local), sxz(local);

  const int n = np_;

  for (size_t e = 0; e < elems.size(); ++e) {
    const Element& el = elems[e];
    const int* nd = el.node.data();

    // 1. Gather nodal displacements.
    for (int l = 0; l < local; ++l) {
      ulx[l] = ux[nd[l]];
      ulz[l] = uz[nd[l]];
    }

    // 2. Reference-space derivatives at each GLL node.
    //    With deriv(r,c) = d(phi_c)/dxi at node x_r:
    //    d/dxi  at (i,j) = sum_a deriv(i,a) u(a,j)
    //    d/dzeta at (i,j) = sum_b deriv(j,b) u(i,b)
    for (int i = 0; i < n; ++i) {
      for (int j = 0; j < n; ++j) {
        int l = i * n + j;
        double ux_xi = 0.0, uz_xi = 0.0, ux_ze = 0.0, uz_ze = 0.0;
        for (int a = 0; a < n; ++a) {
          double da = gll_.deriv(i, a);  // d(phi_a)/dxi at node i
          ux_xi += da * ulx[a * n + j];
          uz_xi += da * ulz[a * n + j];
        }
        for (int b = 0; b < n; ++b) {
          double db = gll_.deriv(j, b);  // d(phi_b)/dzeta at node j
          ux_ze += db * ulx[i * n + b];
          uz_ze += db * ulz[i * n + b];
        }
        dxi_x[l] = ux_xi;
        dxi_z[l] = uz_xi;
        dzeta_x[l] = ux_ze;
        dzeta_z[l] = uz_ze;
      }
    }

    // 3. Physical derivatives and stresses.
    double ePot = 0.0;
    for (int i = 0; i < n; ++i) {
      for (int j = 0; j < n; ++j) {
        int l = i * n + j;
        double ux_dx = el.ax * dxi_x[l];
        double ux_dz = el.az * dzeta_x[l];
        double uz_dx = el.ax * dxi_z[l];
        double uz_dz = el.az * dzeta_z[l];

        double exx = ux_dx;
        double ezz = uz_dz;
        double exz = 0.5 * (ux_dz + uz_dx);

        double lam = mesh_.lambda(static_cast<int>(e), l);
        double mu = mesh_.mu(static_cast<int>(e), l);
        sxx[l] = (lam + 2.0 * mu) * exx + lam * ezz;
        szz[l] = lam * exx + (lam + 2.0 * mu) * ezz;
        sxz[l] = 2.0 * mu * exz;

        if (elemEnergy) {
          double wq = gll_.w[i] * gll_.w[j] * el.jac;
          ePot += 0.5 * wq * (sxx[l] * exx + szz[l] * ezz + 2.0 * sxz[l] * exz);
        }
      }
    }
    if (elemEnergy) (*elemEnergy)[e] = ePot;

    // 4. Contract with the weak-form test-function gradients (SBP form):
    //    force_x(i,j) = jac*ax*w_j sum_a (w_a D[i][a]) sxx(a,j)
    //                 + jac*az*w_i sum_b (w_b D[j][b]) sxz(i,b)
    for (int i = 0; i < n; ++i) {
      for (int j = 0; j < n; ++j) {
        int l = i * n + j;
        double fx1 = 0.0, fz1 = 0.0, fx2 = 0.0, fz2 = 0.0;
        for (int a = 0; a < n; ++a) {
          double q = gll_.w[a] * gll_.deriv(a, i);  // l_i'(x_a) w_a
          fx1 += q * sxx[a * n + j];
          fz1 += q * sxz[a * n + j];
        }
        for (int b = 0; b < n; ++b) {
          double q = gll_.w[b] * gll_.deriv(b, j);  // l_j'(z_b) w_b
          fx2 += q * sxz[i * n + b];
          fz2 += q * szz[i * n + b];
        }
        double gx = el.jac * (el.ax * gll_.w[j] * fx1 + el.az * gll_.w[i] * fx2);
        double gz = el.jac * (el.ax * gll_.w[j] * fz1 + el.az * gll_.w[i] * fz2);
        // Weak form of (-div sigma) gives the negative of the integrated flux,
        // so the stiffness contribution is -(K u); add external force on top.
        accx[nd[l]] += -gx;
        accz[nd[l]] += -gz;
      }
    }
  }

  // 5. Add body forces and apply the inverse (lumped) mass.
  outx.resize(nn);
  outz.resize(nn);
  for (std::size_t g = 0; g < nn; ++g) {
    double rx = accx[g] + (fx ? (*fx)[g] : 0.0);
    double rz = accz[g] + (fz ? (*fz)[g] : 0.0);
    outx[g] = rx / mass[g];
    outz[g] = rz / mass[g];
  }
}

void Operator::acceleration(const std::vector<double>& ux, const std::vector<double>& uz,
                            const std::vector<double>& fx, const std::vector<double>& fz,
                            std::vector<double>& outx, std::vector<double>& outz) const {
  kernel(ux, uz, &fx, &fz, outx, outz, nullptr);
}

void Operator::applyStiffness(const std::vector<double>& ux, const std::vector<double>& uz,
                              std::vector<double>& outx, std::vector<double>& outz) const {
  kernel(ux, uz, nullptr, nullptr, outx, outz, nullptr);
}

double Operator::potentialEnergy(const std::vector<double>& ux, const std::vector<double>& uz) const {
  std::vector<double> oe;
  std::vector<double> tmp1, tmp2;
  kernel(ux, uz, nullptr, nullptr, tmp1, tmp2, &oe);
  double s = 0.0;
  for (double v : oe) s += v;
  return s;
}

std::vector<double> Operator::elementEnergy(const std::vector<double>& ux,
                                            const std::vector<double>& uz) const {
  std::vector<double> oe, tmp1, tmp2;
  kernel(ux, uz, nullptr, nullptr, tmp1, tmp2, &oe);
  return oe;
}

}  // namespace ew
