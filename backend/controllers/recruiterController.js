const dotenv = require('dotenv');
const Recruiter = require('../models/recruiterSchema');
const { createProfile } = require('../services/recruiterAuth');
const { createJob, updateJobStatus } = require('../services/jobService');
const { getRecruiterDashboardData, updateApplicationStatus, handleFeedback } = require('../services/recruiterService');
dotenv.config();

const validEmail = (email) => {
    const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return regex.test(email);
};

const checkStrength = (password) => {
    const regex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!#%*?&])[A-Za-z\d@$!#%*?&]{8,}$/;
    return regex.test(password);
};

const registerRecruiter = async (req, res) => {
    const { name, email, password, recruiterAvatar } = req.body;

    if (!name || !email || !password)
        return res.status(400).json({ message: "All fields are required" });

    const normalizedEmail = email.toLowerCase();

    if (!validEmail(normalizedEmail))
        return res.status(400).json({ message: "please enter correct email" });

    if (!checkStrength(password))
        return res.status(400).json({ message: "password too weak or short" });

    if (!recruiterAvatar)
        return res.status(400).json({ message: "Avatar is required" });

    try {
        const existingRecruiter = await Recruiter.findOne({ email: normalizedEmail });
        if (existingRecruiter)
            return res.status(409).json({ message: "Email already registered" });

        const recruiter = await Recruiter.create({
            name: name,
            email: normalizedEmail,
            password: password,
            recruiterAvatar: recruiterAvatar
        });

        if (!recruiter)
            return res.status(500).json({ message: "some error saving recruiter" });

        const token = createProfile(recruiter);
        if (!token)
            return res.status(500).json({ message: "Some error occured" });

        return res.cookie("token", token, {
            sameSite: process.env.ISPROD ? "none" : "lax",
            secure: process.env.ISPROD,
            httpOnly: true,
            maxAge: 10 * 86400 * 1000
        }).status(201).json({ message: "Recruiter created successfully" });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error registering Recruiter!" });
    }
};

const loginRecruiter = async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password)
        return res.status(400).json({ message: "All fields are required" });

    const normalizedEmail = email.toLowerCase();

    if (!validEmail(normalizedEmail))
        return res.status(400).json({ message: "please enter correct email" });

    try {
        const existingRecruiter = await Recruiter.findOne({ email: normalizedEmail });
        if (!existingRecruiter)
            return res.status(401).json({ message: "please enter correct email or password" });

        const checkPassword = await existingRecruiter.comparePassword(password);

        if (checkPassword) {
            const token = createProfile(existingRecruiter);
            return res.cookie("token", token, {
                sameSite: process.env.ISPROD ? "none" : "lax",
                secure: process.env.ISPROD,
                httpOnly: true,
                maxAge: 10 * 86400 * 1000
            }).status(200).json({ message: "Recruiter loggedin successfully" });
        }

        return res.status(401).json({ message: "please enter correct email or password" });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error logging in!" });
    }
};

const logoutRecruiter = async (req, res) => {
    try {
        return res.clearCookie("token", {
            sameSite: process.env.ISPROD ? "none" : "lax",
            secure: process.env.ISPROD,
            httpOnly: true,
            path: "/"
        }).status(200).json({ message: "Recruiter logged out successfully!" });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error logging out!" });
    }
};

const createJobHandler = async (req, res) => {
    try {
        const result = await createJob({
            recruiter: req.recruiter,
            jobCoverFile: req.file,
            body: req.body
        });
        return res.status(201).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error("JOB CREATION ERROR:", err);
        if (err.code === 11000) {
            return res.status(400).json({ message: "Job with similar details can be created only once!" });
        }
        return res.status(500).json({ message: "Failed to create job!" });
    }
};

const recruiterData = async (req, res) => {
    try {
        const result = await getRecruiterDashboardData({
            recruiter: req.recruiter,
            pageParam: req.query.page
        });
        return res.status(200).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        return res.status(500).json({ message: err.message });
    }
};

const updateJob = async (req, res) => {
    try {
        const result = await updateJobStatus({
            recruiter: req.recruiter,
            jobId: req.body.jobId,
            setStatus: req.body.setStatus
        });
        return res.status(200).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        return res.status(500).json({ message: err.message });
    }
};

const updateApplication = async (req, res) => {
    try {
        const result = await updateApplicationStatus({
            recruiter: req.recruiter,
            applicationId: req.body.applicationId,
            applicationStatus: req.body.applicationStatus
        });
        return res.status(200).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        return res.status(500).json({ message: "Some error occurred" });
    }
};

const handleFeedbackHandler = async (req, res) => {
    try {
        const result = await handleFeedback({
            recruiter: req.recruiter,
            feedback: req.body.feedback,
            jobId: req.body.jobId,
            applicationId: req.body.applicationId
        });
        return res.status(201).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        return res.status(500).json({ error: err.message });
    }
};

const recruiterController = {
    registerRecruiter,
    loginRecruiter,
    logoutRecruiter,
    createJob: createJobHandler,
    recruiterData,
    updateJob,
    updateApplication,
    handleFeedback: handleFeedbackHandler
};

module.exports = { recruiterController };