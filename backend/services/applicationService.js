const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const pdfParse = require('pdf-parse');
const Application = require('../models/applicationSchema');
const Job = require('../models/jobSchema');
const { getNormalizedEmbedding } = require('./generateEmbedding');
const { calculateAtsScore } = require('./atsScoring');
const { cleanResumeText } = require('./textCleaner');
const { uploadOnCloudinary } = require('./cloudinary');
const { extractSkillsAndExperience } = require('./requiredParams');

const APPLICATIONS_PER_PAGE = Number(process.env.APPLICATIONS_PER_PAGE) || 10;

/**
 * Process a resume PDF upload and submit a new job application.
 */
const processAndSubmitApplication = async ({ user, resumeFile, jobId }) => {
    if (!user) {
        const error = new Error("unauthenticated");
        error.statusCode = 401;
        throw error;
    }

    if (!jobId) {
        const error = new Error("Invalid Job!");
        error.statusCode = 400;
        throw error;
    }

    if (!resumeFile) {
        const error = new Error("Resume is required!");
        error.statusCode = 400;
        throw error;
    }

    if (resumeFile.mimetype !== "application/pdf") {
        const error = new Error("Only PDF files are allowed!");
        error.statusCode = 400;
        throw error;
    }

    const filePath = path.resolve(resumeFile.path);

    try {
        const [job, alreadyApplied] = await Promise.all([
            Job.findOne({ _id: jobId, status: true }),
            Application.findOne({ jobId, submittedBy: user.id })
        ]);

        if (!job) {
            const error = new Error("Job not found!");
            error.statusCode = 404;
            throw error;
        }

        if (alreadyApplied) {
            const error = new Error("Application can be sent only once!");
            error.statusCode = 409;
            throw error;
        }

        if (!Array.isArray(job.embedding) || job.embedding.length === 0) {
            const error = new Error("Job embedding missing!");
            error.statusCode = 500;
            throw error;
        }

        let buffer;
        try {
            buffer = await fs.promises.readFile(filePath);
        } catch (err) {
            console.error("FILE READ ERROR:", err);
            const error = new Error("Failed to read resume file");
            error.statusCode = 500;
            throw error;
        }

        let parsedResume;
        try {
            parsedResume = await pdfParse(new Uint8Array(buffer));
        } catch (err) {
            console.error("PDF PARSE ERROR:", err);
            const error = new Error("Unable to parse resume PDF");
            error.statusCode = 400;
            throw error;
        }

        const text = parsedResume.text;
        if (!text || text.length < 100) {
            const error = new Error("Invalid or scanned resume PDF");
            error.statusCode = 400;
            throw error;
        }

        const cleanedText = cleanResumeText(text);

        let extracted;
        try {
            extracted = await extractSkillsAndExperience(cleanedText);
        } catch (err) {
            console.error("Extraction error:", err);
            const error = new Error("Failed to extract resume data");
            error.statusCode = 500;
            throw error;
        }

        const candidateSkills = Array.isArray(extracted.skills)
            ? [...new Set(extracted.skills.map(s => s.toLowerCase()))]
            : [];

        const exp = Number(extracted.experience);
        const candidateExperience = Number.isFinite(exp) && exp >= 0 && exp <= 30 ? exp : 0;

        const [resumeEmbedding, uploaded] = await Promise.all([
            getNormalizedEmbedding(cleanedText),
            uploadOnCloudinary(filePath)
        ]);

        if (!uploaded?.secure_url) {
            const error = new Error("Resume upload failed");
            error.statusCode = 500;
            throw error;
        }

        const atsResult = calculateAtsScore({
            resumeText: cleanedText,
            candidateSkills,
            candidateExperience,
            resumeEmbedding,
            job,
        });

        const application = await Application.create({
            jobId,
            submittedBy: user.id,
            skills: candidateSkills,
            experience: candidateExperience,
            resume: uploaded.secure_url,
            atsScore: atsResult.score,
            atsBreakdown: atsResult.breakdown,
            atsExplanation: atsResult.explanation,
        });

        return {
            score: atsResult.score,
            breakdown: atsResult.breakdown,
            explanation: atsResult.explanation,
            application: {
                skills: application.skills,
                experience: application.experience,
                status: application.status,
                resume: application.resume,
                atsScore: atsResult.score,
                atsBreakdown: atsResult.breakdown,
                atsExplanation: atsResult.explanation,
            },
            message: "Application submitted successfully"
        };
    } finally {
        if (resumeFile?.path) {
            try {
                if (fs.existsSync(resumeFile.path)) {
                    await fs.promises.unlink(resumeFile.path);
                }
            } catch {
                // Ignore cleanup error if file was already unlinked by uploadOnCloudinary
            }
        }
    }
};

/**
 * Fetch aggregated dashboard stats and paginated application list for a user.
 */
const getUserDashboardData = async ({ user, pageParam }) => {
    if (!user) {
        const error = new Error("Unauthenticated!");
        error.statusCode = 401;
        throw error;
    }

    const page = Math.max(1, Number(pageParam) || 1);
    const skip = (page - 1) * APPLICATIONS_PER_PAGE;
    const userObjectId = new mongoose.Types.ObjectId(user.id);

    const aggregateResult = await Application.aggregate([
        { $match: { submittedBy: userObjectId } },
        {
            $facet: {
                stats: [
                    {
                        $group: {
                            _id: null,
                            totalCount: { $sum: 1 },
                            acceptedCount: {
                                $sum: { $cond: [{ $eq: ["$status", "Accepted"] }, 1, 0] }
                            },
                            rejectedCount: {
                                $sum: { $cond: [{ $eq: ["$status", "Rejected"] }, 1, 0] }
                            },
                            underReviewCount: {
                                $sum: { $cond: [{ $eq: ["$status", "UnderReview"] }, 1, 0] }
                            },
                            avgAts: { $avg: "$atsScore" },
                            maxAts: { $max: "$atsScore" },
                            minAts: { $min: "$atsScore" }
                        }
                    }
                ],
                applications: [
                    { $sort: { atsScore: -1, createdAt: -1 } },
                    { $skip: skip },
                    { $limit: APPLICATIONS_PER_PAGE },
                    {
                        $lookup: {
                            from: "jobs",
                            localField: "jobId",
                            foreignField: "_id",
                            as: "jobId"
                        }
                    },
                    { $unwind: { path: "$jobId", preserveNullAndEmptyArrays: true } },
                    {
                        $lookup: {
                            from: "feedbacks",
                            localField: "feedback",
                            foreignField: "_id",
                            as: "feedback"
                        }
                    },
                    { $unwind: { path: "$feedback", preserveNullAndEmptyArrays: true } }
                ]
            }
        }
    ]);

    const facetData = aggregateResult[0] || { stats: [], applications: [] };
    const stats = facetData.stats[0] || {
        totalCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        underReviewCount: 0,
        avgAts: 0,
        maxAts: 0,
        minAts: 0
    };

    const userDataObj = {
        id: user.id,
        name: user.name,
        email: user.email,
        userAvatar: user.userAvatar,
        avgScore: stats.avgAts,
        highestScore: stats.maxAts,
        lowestScore: stats.minAts,
    };

    const applicationsData = facetData.applications.map(application => ({
        id: application._id,
        skills: application.skills,
        experience: application.experience,
        jobId: application.jobId ? {
            _id: application.jobId._id,
            title: application.jobId.title,
            desc: application.jobId.desc
        } : null,
        atsScore: application.atsScore,
        atsBreakdown: application.atsBreakdown,
        atsExplanation: application.atsExplanation,
        status: application.status,
        resume: application.resume,
        feedback: application.feedback ? {
            _id: application.feedback._id,
            feedback: application.feedback.feedback,
            applicationId: application.feedback.applicationId
        } : null
    }));

    const pageCount = Math.ceil(stats.totalCount / APPLICATIONS_PER_PAGE) || 1;

    const pagination = {
        applicationCount: stats.totalCount,
        underReviewCount: stats.underReviewCount,
        acceptedCount: stats.acceptedCount,
        rejectedCount: stats.rejectedCount,
        pageCount
    };

    return { user: userDataObj, applications: applicationsData, pagination };
};

module.exports = {
    processAndSubmitApplication,
    getUserDashboardData
};
