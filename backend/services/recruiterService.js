const mongoose = require('mongoose');
const Job = require('../models/jobSchema');
const Application = require('../models/applicationSchema');
const Feedback = require('../models/feedbackSchema');

const JOBS_PER_PAGE = Number(process.env.JOBS_PER_PAGE) || 10;

/**
 * Fetch recruiter dashboard statistics and paginated job list.
 */
const getRecruiterDashboardData = async ({ recruiter, pageParam }) => {
    if (!recruiter) {
        const error = new Error("Unauthorized!");
        error.statusCode = 401;
        throw error;
    }

    const page = Math.max(1, Number(pageParam) || 1);
    const skip = (page - 1) * JOBS_PER_PAGE;
    const recruiterId = new mongoose.Types.ObjectId(recruiter.id);

    const jobsStatsPromise = Job.aggregate([
        {
            $match: { createdBy: recruiterId }
        },
        {
            $lookup: {
                from: "applications",
                foreignField: "jobId",
                localField: '_id',
                as: "total_applications"
            }
        },
        {
            $addFields: {
                totalApplications: { $size: "$total_applications" },
                acceptedApplications: {
                    $size: {
                        $filter: {
                            input: "$total_applications",
                            as: "apps",
                            cond: { $eq: ["$$apps.status", "Accepted"] }
                        }
                    }
                },
                rejectedApplications: {
                    $size: {
                        $filter: {
                            input: "$total_applications",
                            as: "apps",
                            cond: { $eq: ["$$apps.status", "Rejected"] }
                        }
                    }
                },
                applicationsRemainingToReview: {
                    $size: {
                        $filter: {
                            input: "$total_applications",
                            as: "apps",
                            cond: { $in: ["$$apps.status", ["Applied", "UnderReview"]] }
                        }
                    }
                },
                applicationsSubmittedToday: {
                    $size: {
                        $filter: {
                            input: "$total_applications",
                            as: "apps",
                            cond: {
                                $gte: ["$$apps.createdAt", {
                                    $dateTrunc: {
                                        date: "$$NOW",
                                        unit: "day"
                                    }
                                }]
                            }
                        }
                    }
                }
            }
        },
        {
            $project: {
                _id: 1,
                title: 1,
                totalApplications: 1,
                acceptedApplications: 1,
                rejectedApplications: 1,
                applicationsRemainingToReview: 1,
                applicationsSubmittedToday: 1
            }
        }
    ]);

    const jobCountPromise = Job.countDocuments({ createdBy: recruiter.id });
    const jobOpenCountPromise = Job.countDocuments({ createdBy: recruiter.id, status: true });
    const jobCloseCountPromise = Job.countDocuments({ createdBy: recruiter.id, status: false });
    const jobsPromise = Job.find({ createdBy: recruiter.id }).lean().sort({ status: -1, createdAt: -1 }).skip(skip).limit(JOBS_PER_PAGE);

    const [jobCount, jobs, jobsOpen, jobsClosed, jobsStats] = await Promise.all([
        jobCountPromise, jobsPromise, jobOpenCountPromise, jobCloseCountPromise, jobsStatsPromise
    ]);

    const recruiterDataObj = {
        id: recruiter.id,
        name: recruiter.name,
        email: recruiter.email,
        recruiterAvatar: recruiter.recruiterAvatar
    };

    let jobsData = jobs.map(job => ({
        id: job._id,
        title: job.title,
        desc: job.desc,
        skillsRequired: (job.skillsRequired || []).sort((a, b) => a.length - b.length),
        jobCover: job.jobCover,
        experienceRequired: job.experienceRequired,
        status: job.status
    }));

    jobsData = jobsData.map(job => {
        const stat = jobsStats.find(
            s => s._id.toString() === job.id.toString()
        );

        return {
            ...job,
            stats: stat || {
                totalApplications: 0,
                acceptedApplications: 0,
                rejectedApplications: 0,
                applicationsRemainingToReview: 0,
                applicationsSubmittedToday: 0
            }
        };
    });

    const applicationsStats = {
        totalApplications: jobsStats.reduce((acc, job) => acc + job.totalApplications, 0),
        acceptedApplications: jobsStats.reduce((acc, job) => acc + job.acceptedApplications, 0),
        rejectedApplications: jobsStats.reduce((acc, job) => acc + job.rejectedApplications, 0),
        applicationsRemainingToReview: jobsStats.reduce((acc, job) => acc + job.applicationsRemainingToReview, 0),
        applicationsSubmittedToday: jobsStats.reduce((acc, job) => acc + job.applicationsSubmittedToday, 0)
    };

    const pageCount = Math.ceil(jobCount / JOBS_PER_PAGE);

    const pagination = {
        jobCount,
        pageCount,
        jobsData,
        jobsClosed,
        jobsOpen,
        applicationsStats
    };

    return { recruiter: recruiterDataObj, pagination };
};

/**
 * Update candidate application status (Accepted or Rejected).
 */
const updateApplicationStatus = async ({ recruiter, applicationId, applicationStatus }) => {
    if (!recruiter) {
        const error = new Error("unauthenticated!");
        error.statusCode = 401;
        throw error;
    }

    if (!applicationId || !applicationStatus) {
        const error = new Error("All fields required");
        error.statusCode = 400;
        throw error;
    }

    if (applicationStatus !== 'Accepted' && applicationStatus !== 'Rejected') {
        const error = new Error("wrong status");
        error.statusCode = 400;
        throw error;
    }

    const application = await Application.findById(applicationId);
    if (!application) {
        const error = new Error("application not found");
        error.statusCode = 404;
        throw error;
    }

    const job = await Job.findById(application.jobId);
    if (!job) {
        const error = new Error("job not found");
        error.statusCode = 404;
        throw error;
    }

    if (job.createdBy.toString() !== recruiter.id) {
        const error = new Error("unauthorized");
        error.statusCode = 403;
        throw error;
    }

    if (application.status === 'Accepted' || application.status === 'Rejected') {
        const error = new Error("wrong request!");
        error.statusCode = 409;
        throw error;
    }

    if (application.status !== 'UnderReview') {
        const error = new Error("Invalid Transition");
        error.statusCode = 409;
        throw error;
    }

    const response = await Application.updateOne(
        { _id: applicationId, jobId: job._id },
        { $set: { status: applicationStatus } },
        { new: true }
    );

    if (response.modifiedCount !== 1) {
        const error = new Error("Application not found");
        error.statusCode = 404;
        throw error;
    }

    return { message: "Status updated successfully" };
};

/**
 * Submit candidate application feedback from recruiter.
 */
const handleFeedback = async ({ recruiter, feedback, jobId, applicationId }) => {
    if (!recruiter) {
        const error = new Error("unauthenticated");
        error.statusCode = 401;
        throw error;
    }

    if (!feedback || !jobId || !applicationId) {
        const error = new Error("all fields required");
        error.statusCode = 400;
        throw error;
    }

    const application = await Application.findOne({ jobId: jobId, _id: applicationId });
    if (!application) {
        const error = new Error("application not found");
        error.statusCode = 404;
        throw error;
    }

    const response = await Feedback.findOneAndUpdate(
        { jobId: jobId, applicationId: applicationId },
        { $push: { feedback: feedback } },
        { upsert: true, new: true }
    );

    if (!application.feedback) {
        application.feedback = response._id;
        await application.save();
    }

    return { message: "feedback added" };
};

module.exports = {
    getRecruiterDashboardData,
    updateApplicationStatus,
    handleFeedback
};
