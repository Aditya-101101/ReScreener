import api from "./axios";

export const jobApi = {
  getAllJobs: (page = 1) => api.get(`/jobs/?page=${page}`),
  getJobApplications: (jobId, page = 1) => api.get(`/jobs/applications?jobId=${jobId}&page=${page}`),
  generateReview: (data) => api.post("/jobs/application-review", data),
};

export default jobApi;
