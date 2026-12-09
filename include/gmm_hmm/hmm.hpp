// Hidden Markov Model with multivariate Gaussian emissions.
//
// Inference (forward-backward posterior marginals / pairwise posteriors and
// Viterbi decoding) is performed entirely in the log domain with max-shift
// log-sum-exp.  No forward/backward probability is ever formed as a raw
// product, so sequences of tens of thousands of steps cannot underflow and
// the posterior matrices never collapse to zero.
//
// Learning is Baum-Welch EM with the same monotonicity acceptance / damping
// machinery as GaussianMixture and the same covariance stabilisation.
#pragma once

#include <cstdint>
#include <vector>

#include "gmm_hmm/gaussian.hpp"
#include "gmm_hmm/matrix.hpp"

namespace gmh {

struct HmmOptions {
    int k = 3;                     // number of hidden states (1..total frames)
    int max_iter = 100;             // Baum-Welch iterations
    double tolerance = 1e-10;       // relative LL convergence
    double cov_floor_rel = 1e-12;   // eigen floor relative to lambda_max
    double cov_floor_abs = 1e-18;   // absolute eigen floor (standardised space)
    double trans_floor = 1e-12;     // pseudocount / zero-prob floor for A and pi
    double min_state_mass = 1e-9;   // below this occupancy a state keeps its emission
    std::uint64_t seed = 20261211ULL;
    int kmeans_iter = 40;
    bool standardize = true;         // fit-time per-feature standardisation
    int line_search_depth = 6;
    bool verbose = false;
};

struct HmmPosterior {
    Matrix gamma;                  // T x K smoothed state marginals, rows sum to 1
    std::vector<Matrix> xi;        // T-1 matrices K x K pairwise posteriors
    std::vector<std::vector<double>> log_alpha;  // T x K (diagnostic)
    std::vector<std::vector<double>> log_beta;   // T x K (diagnostic)
    Matrix emission_loglik;                      // T x K log b_t(k)
    double log_likelihood = 0.0;  // log P(sequence | model)
    double max_normalization_error = 0.0;
};

class GaussianHMM {
public:
    GaussianHMM() = default;

    // Construct a ready-to-infer HMM with parameters in the observation's
    // coordinate system.  start has length K and is normalised; trans is
    // K x K row-stochastic; emissions are K Gaussian parameters (their
    // covariances are stabilised on construction).
    GaussianHMM(std::vector<double> start_prob,
                Matrix transition,
                std::vector<GaussianEmission> emissions,
                double cov_floor_rel = 1e-12,
                double cov_floor_abs = 1e-18);

    // Learn parameters from one sequence (T x D) or several sequences via
    // Baum-Welch.  When options.standardize is true the sequences are
    // internally standardised with pooled data scales; stored parameters are
    // mapped back to the original units.
    void fit(const Matrix& sequence, const HmmOptions& options = HmmOptions{});
    void fit(const std::vector<Matrix>& sequences,
             const HmmOptions& options = HmmOptions{});

    // ---- inference --------------------------------------------------------
    HmmPosterior forwardBackward(const Matrix& sequence) const;
    Matrix posterior(const Matrix& sequence) const;  // gamma only
    std::vector<int> viterbi(const Matrix& sequence, double* log_path = nullptr) const;
    double logLikelihood(const Matrix& sequence) const;

    // ---- accessors --------------------------------------------------------
    int states() const noexcept { return k_; }
    int dimension() const noexcept { return d_; }
    bool fitted() const noexcept { return fitted_; }
    bool converged() const noexcept { return converged_; }
    int iterations() const noexcept { return iterations_; }
    const std::vector<double>& startProbability() const noexcept { return start_; }
    const Matrix& transition() const noexcept { return trans_; }
    const std::vector<GaussianEmission>& emissions() const noexcept { return emit_; }
    const std::vector<double>& logLikelihoodHistory() const noexcept { return ll_history_; }
    double lastNormalizationError() const noexcept { return last_norm_error_; }

    // Feature scaling used by a standardised fit: z = (x - shift)/scale.
    const std::vector<double>& featureShift() const noexcept { return shift_; }
    const std::vector<double>& featureScale() const noexcept { return scale_; }

private:
    struct Params {
        std::vector<double> start;
        Matrix trans;
        std::vector<GaussianEmission> emit;
    };

    void validateSequence(const Matrix& seq) const;
    void buildFromParams(std::vector<double> start_prob, Matrix transition,
                         std::vector<GaussianEmission> emissions,
                         double floor_rel, double floor_abs);
    std::vector<Matrix> standardizeSequences(const std::vector<Matrix>& seqs) const;

    // Log-domain forward/backward for one sequence; B is precomputed
    // T x K emission log-likelihoods (row-major T*K).
    static std::vector<double> emissionLogLikelihoods(const Matrix& seq,
                                                      const std::vector<GaussianEmission>& emit);
    HmmPosterior inferOne(const Matrix& seq,
                          const std::vector<double>& start_prob,
                          const Matrix& transition,
                          const std::vector<GaussianEmission>& emissions) const;
    std::vector<int> viterbiImpl(const Matrix& seq,
                                 const std::vector<double>& start_prob,
                                 const Matrix& transition,
                                 const std::vector<GaussianEmission>& emissions,
                                 double* log_path) const;
    Params bwStep(const std::vector<Matrix>& zseqs,
                  const std::vector<HmmPosterior>& posts,
                  const HmmOptions& opt, const Params& current) const;
    Params blendParams(const Params& a, const Params& b, double alpha,
                      const HmmOptions& opt) const;
    void storeZParamsToOriginal(const Params& p, const HmmOptions& opt);

    int k_ = 0;
    int d_ = 0;
    bool fitted_ = false;
    bool converged_ = false;
    int iterations_ = 0;

    std::vector<double> start_;
    Matrix trans_;
    std::vector<GaussianEmission> emit_;

    std::vector<double> shift_;
    std::vector<double> scale_;

    std::vector<double> ll_history_;
    double last_norm_error_ = 0.0;
};

}  // namespace gmh
