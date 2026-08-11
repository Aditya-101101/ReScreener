const path = require('path');
const fs = require('fs');
const Job = require('../models/jobSchema');
const Application = require('../models/applicationSchema');
const { getEmbedding } = require('./generateEmbedding');
const { uploadJobCover } = require('./cloudinary');
const { generateApplicationReview } = require('./generateReview');

const JOBS_PER_PAGE = Number(process.env.JOBS_PER_PAGE) || 10;
const APPLICATIONS_PER_PAGE = Number(process.env.APPLICATIONS_PER_PAGE || 10) + 6;

const generateEmbedding = async (text) => {
    const vec = await getEmbedding(`${text}`);
    return vec;
};

/**
 * Create a new job posting with embedding and cover image upload.
 */
const createJob = async ({ recruiter, jobCoverFile, body }) => {
    if (!recruiter) {
        const error = new Error("unauthenticated");
        error.statusCode = 401;
        throw error;
    }

    let { title, desc, skillsRequired, experienceRequired } = body;
    title = title?.trim();
    desc = desc?.trim();

    if (!title || !desc) {
        const error = new Error("All fields are required!");
        error.statusCode = 400;
        throw error;
    }

    const expReq = Number(experienceRequired);
    if (Number.isNaN(expReq) || expReq < 0 || expReq > 30) {
        const error = new Error("Experience required must be a valid number");
        error.statusCode = 400;
        throw error;
    }

    try {
        skillsRequired = JSON.parse(skillsRequired);
    } catch {
        const error = new Error("Invalid skills format");
        error.statusCode = 400;
        throw error;
    }

    if (!Array.isArray(skillsRequired)) {
        const error = new Error("Wrong field value!");
        error.statusCode = 400;
        throw error;
    }

    if (desc.length < 20 || desc.length > 1500) {
        const error = new Error("Description length error!");
        error.statusCode = 400;
        throw error;
    }

    if (!jobCoverFile) {
        const error = new Error("Job cover is required");
        error.statusCode = 400;
        throw error;
    }

    if (!jobCoverFile.mimetype.startsWith("image/")) {
        const error = new Error("Invalid file type");
        error.statusCode = 400;
        throw error;
    }

    if (jobCoverFile.size > 5 * 1024 * 1024) {
        const error = new Error("File too large (max 5MB)");
        error.statusCode = 400;
        throw error;
    }

    const filePath = path.resolve(jobCoverFile.path);

    try {
        const normalizedSkills = Array.isArray(skillsRequired)
            ? [...new Set(skillsRequired.map(s => s.toLowerCase()))]
            : [];

        const jobEmbeddingData = JSON.stringify({
            title: title,
            skillsRequired: normalizedSkills || [],
            experienceRequired: expReq
        });

        const [jobEmbedding, uploaded] = await Promise.all([
            generateEmbedding(jobEmbeddingData),
            uploadJobCover(filePath)
        ]);

        if (!jobEmbedding || !Array.isArray(jobEmbedding)) {
            const error = new Error("Some error occured");
            error.statusCode = 409;
            throw error;
        }

        if (!uploaded?.secure_url) {
            const error = new Error("Job Cover upload failed");
            error.statusCode = 500;
            throw error;
        }

        const job = await Job.create({
            title: title,
            desc: desc,
            skillsRequired: normalizedSkills || [],
            experienceRequired: expReq || 0,
            jobCover: uploaded.secure_url || null,
            createdBy: recruiter.id,
            embedding: jobEmbedding
        });

        const jobData = {
            title: job.title,
            desc: job.desc,
            skillsRequired: job.skillsRequired,
            experienceRequired: job.experienceRequired,
            jobCover: job.jobCover,
        };

        return { job: jobData, message: "Job created Successfully!" };
    } catch (err) {
        if (err.code === 11000) {
            const error = new Error("Job with similar details can be created only once!");
            error.statusCode = 400;
            throw error;
        }
        throw err;
    } finally {
        if (jobCoverFile?.path) {
            try {
                if (fs.existsSync(jobCoverFile.path)) {
                    await fs.promises.unlink(jobCoverFile.path);
                }
            } catch {
                // Ignore cleanup error if file was already unlinked by uploadJobCover
            }
        }
    }
};

/**
 * Fetch all open jobs with pagination for candidates.
 */
const getAllJobs = async ({ pageParam }) => {
    const page = Math.max(1, Number(pageParam) || 1);
    const skip = (page - 1) * JOBS_PER_PAGE;

    const jobCountPromise = Job.countDocuments();
    const jobsPromise = Job.find({ status: true }, {
        title: 1,
        desc: 1,
        jobCover: 1,
        skillsRequired: 1,
        experienceRequired: 1
    }).skip(skip).limit(JOBS_PER_PAGE);

    const [jobCount, jobs] = await Promise.all([jobCountPromise, jobsPromise]);
    const pageCount = Math.ceil(jobCount / JOBS_PER_PAGE);

    if (!jobs || jobs.length === 0) {
        return { jobs: [], pagination: { jobCount: 0, pageCount: 0 } };
    }

    const pagination = {
        jobCount,
        pageCount,
    };

    return { jobs, pagination };
};

/**
 * Fetch applications for a specific job (recruiter view) and update status to UnderReview.
 */
const getJobApplications = async ({ recruiter, jobId, pageParam }) => {
    if (!recruiter) {
        const error = new Error("Unauthenticated");
        error.statusCode = 401;
        throw error;
    }

    if (!jobId) {
        const error = new Error("wrong Request!");
        error.statusCode = 400;
        throw error;
    }

    const page = Math.max(1, Number(pageParam) || 1);
    const skip = (page - 1) * APPLICATIONS_PER_PAGE;

    const jobDoc = await Job.findOne({ _id: jobId, createdBy: recruiter.id });

    if (!jobDoc) {
        const error = new Error("Unauthorized");
        error.statusCode = 403;
        throw error;
    }

    const applicationCountPromise = Application.countDocuments({ jobId: jobId });

    const applicationsPromise = Application.find(
        { jobId: jobId },
        {
            skills: 1,
            experience: 1,
            atsScore: 1,
            atsBreakdown: 1,
            atsExplanation: 1,
            status: 1,
            submittedBy: 1,
            createdAt: 1,
            resume: 1,
            jobId: 1
        }
    ).sort({ atsScore: -1 }).populate("submittedBy", { name: 1, email: 1 }).skip(skip).limit(APPLICATIONS_PER_PAGE);

    const response = await Application.updateMany({ jobId: jobId, status: "Applied" }, { status: "UnderReview" });

    if (!response.acknowledged) {
        const error = new Error("Error updating Status!");
        error.statusCode = 500;
        throw error;
    }

    const [applicationCount, applications] = await Promise.all([applicationCountPromise, applicationsPromise]);
    const pageCount = Math.ceil(applicationCount / APPLICATIONS_PER_PAGE);

    const pagination = {
        applicationCount,
        pageCount
    };

    return { applications, pagination };
};

/**
 * Update status of a job (e.g. close job).
 */
const updateJobStatus = async ({ recruiter, jobId, setStatus }) => {
    if (!recruiter) {
        const error = new Error("unauthenticated");
        error.statusCode = 401;
        throw error;
    }

    if (!(setStatus === false)) {
        const error = new Error("wrong request");
        error.statusCode = 409;
        throw error;
    }

    const response = await Job.updateOne({ createdBy: recruiter.id, _id: jobId, status: true }, { status: setStatus });
    if (response.modifiedCount !== 1) {
        const error = new Error("No open job found to update!");
        error.statusCode = 404;
        throw error;
    }

    return { message: "Status updated successfully!" };
};

/**
 * Generate AI review for an application candidate.
 */
const generateJobReview = async ({ recruiter, application }) => {
    if (!recruiter) {
        const error = new Error("unauthenticated");
        error.statusCode = 401;
        throw error;
    }

    if (!application || !application.jobId || !application.resume) {
        const error = new Error("jobId and resume are required");
        error.statusCode = 400;
        throw error;
    }

    const job = await Job.findById(application.jobId);
    if (!job || job.createdBy.toString() !== recruiter.id) {
        const error = new Error("unauthorized");
        error.statusCode = 403;
        throw error;
    }

    const review = await generateApplicationReview(application.resume, job);

    if (!review) {
        const error = new Error("some error occured while generating review");
        error.statusCode = 500;
        throw error;
    }

    return { review };
};

module.exports = {
    createJob,
    getAllJobs,
    getJobApplications,
    updateJobStatus,
    generateJobReview
};
