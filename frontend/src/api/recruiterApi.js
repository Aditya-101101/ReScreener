import api from "./axios";

export const recruiterApi = {
  register: (data) => api.post("/recruiter/signup", data),
  login: (data) => api.post("/recruiter/login", data),
  logout: () => api.get("/recruiter/logout"),
  getRecruiterData: (page = 1) => api.get(`/recruiter/data?page=${page}`),
  createJob: (formData) => api.post("/recruiter/createJob", formData),
  updateJobStatus: (data) => api.patch("/recruiter/update", data),
  updateApplicationStatus: (data) => api.patch("/recruiter/update-applicationStatus", data),
  submitFeedback: (data) => api.post("/recruiter/feedback", data),
};

export default recruiterApi;
