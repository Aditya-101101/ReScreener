import api from "./axios";

export const userApi = {
  register: (data) => api.post("/user/signup", data),
  login: (data) => api.post("/user/login", data),
  logout: () => api.get("/user/logout"),
  getUserData: (page = 1) => api.get(`/user/data?page=${page}`),
  submitApplication: (formData) => api.post("/user/application", formData),
};

export default userApi;
