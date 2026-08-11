const dotenv = require('dotenv');
const { getAllJobs, getJobApplications, generateJobReview } = require('../services/jobService');
dotenv.config();

const allJobs = async (req, res) => {
    try {
        const result = await getAllJobs({ pageParam: req.query.page });
        return res.status(200).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        return res.status(500).json({ error: err.message });
    }
};

const job = async (req, res) => {
    try {
        const result = await getJobApplications({
            recruiter: req.recruiter,
            jobId: req.query.jobId,
            pageParam: req.query.page
        });
        return res.status(200).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        return res.status(500).json({ message: "error fetching the applications" });
    }
};

const generateReview = async (req, res) => {
    try {
        const result = await generateJobReview({
            recruiter: req.recruiter,
            application: req.body.application
        });
        return res.status(201).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        return res.status(500).json({ error: err.message || err });
    }
};

const jobController = {
    allJobs,
    job,
    generateReview
};

module.exports = { jobController };