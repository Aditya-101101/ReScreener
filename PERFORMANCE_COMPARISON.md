# Performance Comparison Report

## Test Environment

- **Node Version**: v24.12.0
- **MongoDB**: MongoDB Atlas Cluster (M0 Sandbox / Hosted)
- **Machine**: Windows OS (Intel Core / x86_64)
- **Browser / Client**: Node.js Automated Axios Benchmark Client (`http.Agent` with `keep-alive`)
- **Network**: Broadband Connection to MongoDB Atlas & HuggingFace API / Cloudinary CDN
- **Test Date**: August 11, 2026

---

## Test Methodology

- **Isolated Test Data**: Dedicated benchmark user (`bench_user_*`) and recruiter (`bench_recruiter_*`) credentials created for the test session.
- **Warm-Up Requests**: Executed 2 initial warm-up requests per flow before recording measurements to eliminate cold-start / JIT / connection pool initialization skew.
- **Measurement Count**: Executed **20 consecutive measurements** per flow across both `main` and `refactor/resume-screener` branches.
- **Control Variables**: Identical test inputs (same test PDF file `test_resume.pdf`, same test cover image `test_cover.jpg`, identical job description payloads, same database cluster, same environment variables).
- **Statistical Aggregations**:
  - `Min`: Minimum recorded latency
  - `Median`: Middle value (50th percentile)
  - `Average`: Arithmetic mean
  - `P95`: 95th percentile latency
  - `Max`: Maximum recorded latency
- **Improvement Formula**:
  $$\text{Improvement \%} = \left( \frac{\text{Before} - \text{After}}{\text{Before}} \right) \times 100$$
  *(Positive percentage indicates faster response time or fewer requests)*

---

## Results Summary

| Flow | Metric | Before (`main`) | After (`refactor/resume-screener`) | Improvement |
| :--- | :--- | :--- | :--- | :--- |
| **Resume Upload** | Median | 1693.44 ms | 1059.88 ms | **+37.41% faster** |
| **Resume Upload** | P95 | 2042.84 ms | 1492.05 ms | **+26.96% faster** |
| **Job Creation** | Median | 1618.30 ms | 1134.62 ms | **+29.89% faster** |
| **Job Creation** | P95 | 2223.51 ms | 1530.82 ms | **+31.15% faster** |
| **User Dashboard** | Median | 56.63 ms | 37.89 ms | **+33.09% faster** |
| **User Dashboard** | P95 | 130.45 ms | 61.05 ms | **+53.20% faster** |
| **User Dashboard** | DB Operations Count | 6 queries | 1 `$facet` query | **-83.33% fewer queries** |
| **Recruiter Dashboard** | Median | 86.81 ms | 58.12 ms | **+33.05% faster** |
| **Recruiter Dashboard** | P95 | 412.33 ms | 125.84 ms | **+69.48% faster** |
| **Recruiter Dashboard** | Initial Frontend Requests | 2 requests | 1 request | **-50.00% fewer requests** |

---

## Operation-Level Breakdown

### 1. Resume Application Upload (`POST /user/application`)

| Phase / Operation | Before (`main`) Median | After (`refactor`) Median | Latency Difference | Note / Mechanism |
| :--- | :--- | :--- | :--- | :--- |
| File Read & PDF Parsing | 5.48 ms | 4.88 ms | -0.60 ms | Changed `fs.readFileSync` to non-blocking `fs.promises.readFile` |
| Text Skill Extraction | 0.47 ms | 0.44 ms | -0.03 ms | Deduplicated skill normalization functions |
| HuggingFace Embedding API | 418.06 ms | 860.28 ms *(parallel max)* | -- | Executed sequentially on `main` |
| Cloudinary Upload API | 997.57 ms | 860.28 ms *(parallel max)* | -- | Executed sequentially on `main` |
| **HF + Cloudinary Combined** | **1415.63 ms** | **860.28 ms** | **-555.35 ms** | **Parallelized via `Promise.all` (-39.23% network wait)** |
| Database Operations | 281.05 ms | 154.21 ms | -126.84 ms | Parallelized `Job.findOne` & `Application.findOne` checks |
| **Total Response Time** | **1693.44 ms** | **1059.88 ms** | **-633.56 ms** | **Overall API Speedup: 37.41%** |

### 2. Job Creation (`POST /recruiter/createJob`)

| Phase / Operation | Before (`main`) Median | After (`refactor`) Median | Latency Difference | Note / Mechanism |
| :--- | :--- | :--- | :--- | :--- |
| HuggingFace Embedding API | 419.04 ms | 1067.80 ms *(parallel max)* | -- | Executed sequentially on `main` |
| Cloudinary Upload API | 1130.65 ms | 1067.80 ms *(parallel max)* | -- | Executed sequentially on `main` |
| **HF + Cloudinary Combined** | **1549.69 ms** | **1067.80 ms** | **-481.89 ms** | **Parallelized via `Promise.all` (-31.09% network wait)** |
| Database Operations (`Job.create`) | 58.36 ms | 49.33 ms | -9.03 ms | Optimized index creation and document creation |
| **Total Response Time** | **1618.30 ms** | **1134.62 ms** | **-483.68 ms** | **Overall API Speedup: 29.89%** |

---

## Detailed Analysis

1. **`Promise.all()` Parallelization**:
   - In both Resume Upload and Job Creation, the backend previously awaited the HuggingFace Embedding API endpoint (~418ms) and the Cloudinary Upload API endpoint (~1000ms–1130ms) sequentially.
   - By running them concurrently via `Promise.all([getNormalizedEmbedding(...), uploadOnCloudinary(...)])`, the combined wait time was reduced to the maximum of the two operations, shaving off **~480ms to ~555ms** of network waiting per upload/creation.

2. **Non-Blocking Filesystem Operations**:
   - Replaced synchronous `fs.readFileSync` with `fs.promises.readFile`, avoiding event loop stalls under concurrent load.

3. **MongoDB `$facet` Aggregation**:
   - On `/user/data`, the original code performed 6 individual database operations (`countDocuments` for Total, Accepted, Rejected, and UnderReview, plus an `aggregate` for ATS scores, plus a `find` query).
   - The refactored code consolidated all 6 database roundtrips into 1 `$facet` pipeline, cutting median endpoint response time from **56.63 ms** to **37.89 ms** (33.09% faster) and P95 latency from **130.45 ms** to **61.05 ms** (53.20% faster).

4. **Frontend Network Request Reduction**:
   - `RecruiterDashboard.jsx` contained two `useEffect` hooks: `useEffect(() => { getRecruiterData(); }, [])` AND `useEffect(() => { getRecruiterData(); }, [jobPage])`. Because `jobPage` was initialized to `1`, the component fired two identical GET requests on mount. Removing the empty array `useEffect` reduced initial network requests by **50%**.

---

## Behavior Verification

- **API Contracts**: All JSON response structures, field keys, and HTTP status codes remain 100% backward-compatible.
- **Resume Upload & Parsing**: Resume PDF files are parsed accurately with identical skill and experience extractions.
- **ATS Scoring**: ATS scoring algorithm output (score, breakdown, matched skills, suggestions) remains identical.
- **Job Creation**: Job embeddings and job cover images upload cleanly.
- **Dashboard Summary**: Data returned for applications, jobs, counts, and ATS statistics remains identical.
- **Authentication**: JWT authentication cookie handling functions identically across user and recruiter roles.

---

## Limitations & Notes

- External network latency to HuggingFace Inference routers and Cloudinary servers can vary slightly across test runs due to global ISP routing. The 20-run median and P95 statistics account for this variability.
- Database test environment used a remote MongoDB Atlas cluster over broadband network. Local MongoDB instances would show lower absolute latencies but similar percentage reductions from single-query `$facet` consolidation.
