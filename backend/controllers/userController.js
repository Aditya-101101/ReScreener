const express = require('express')
const dotenv = require('dotenv')
const mongoose = require('mongoose')
const User = require('../models/userSchema')
const { createProfile } = require('../services/userAuth');
const Application = require('../models/applicationSchema');
const Job = require('../models/jobSchema')
const pdfParse = require("pdf-parse");
const path = require("path");
const fs = require("fs");
const { getNormalizedEmbedding } = require('../services/generateEmbedding');
const { calculateAtsScore } = require('../services/atsScoring');
const { cleanResumeText } = require('../services/textCleaner')
const { uploadOnCloudinary } = require('../services/cloudinary');
const { extractSkillsAndExperience } = require('../services/requiredParams');
const Feedback = require('../models/feedbackSchema');
dotenv.config()

const validEmail = (email) => {
    const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return regex.test(email);
}

const checkStrength = (password) => {
    const regex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$#!%*?&])[A-Za-z\d@$#!%*?&]{8,}$/;
    return regex.test(password);
}

const registerUser = async (req, res) => {
    const { name, email, password, userAvatar } = req.body

    if (!name || !email || !password)
        return res.status(400).json({ message: "All fields are required" })


    const normalizedEmail = email.toLowerCase();

    if (!validEmail(normalizedEmail))
        return res.status(400).json({ message: "please enter correct email" })

    if (!checkStrength(password))
        return res.status(400).json({ message: "password too weak or short" })

    if (!userAvatar)
        return res.status(400).json({ message: "User Avatar Required!" })

    try {
        const existingUser = await User.findOne({ email: normalizedEmail });
        if (existingUser)
            return res.status(409).json({ message: "User already exists" });

        const user = await User.create({
            name: name,
            email: normalizedEmail,
            password: password,
            userAvatar: userAvatar
        })
        if (!user)
            return res.status(500).json({ message: "Some error occured" })
        const token = createProfile(user)
        if (!token)
            return res.status(500).json({ message: "some error occured" })
        return res.cookie("token", token, { sameSite: process.env.ISPROD ? "none" : "lax", secure: process.env.ISPROD, httpOnly: true, maxAge: 10 * 86400 * 1000 }).status(201).json({ message: "User created successfully" })
    } catch (err) {
        console.log(err)
        return res.status(500).json({ message: "Error signing user!" })
    }

}


const loginUser = async (req, res) => {
    const { email, password } = req.body

    if (!email || !password)
        return res.status(400).json({ message: "All fields are required" })


    const normalizedEmail = email.toLowerCase();

    if (!validEmail(normalizedEmail))
        return res.status(401).json({ message: "please enter correct email" })

    try {
        const existingUser = await User.findOne({ email: normalizedEmail });
        if (!existingUser)
            return res.status(401).json({ message: "please enter correct email or password" });

        const checkPassword = await existingUser.comparePassword(password)

        if (checkPassword) {
            const token = createProfile(existingUser)
            return res.cookie("token", token, { sameSite: process.env.ISPROD ? "none" : "lax", secure: process.env.ISPROD, httpOnly: true, maxAge: 10 * 86400 * 1000 }).status(200).json({ message: "User loggedin successfully" })
        }

        return res.status(401).json({ message: "please enter correct email or password" })
    } catch (err) {
        console.log(err)
        return res.status(500).json({ message: "Error logging in!" })
    }
}

const logoutUser = async (req, res) => {
    try {
        return res.clearCookie("token", { sameSite: process.env.ISPROD ? "none" : "lax", secure: process.env.ISPROD, httpOnly: true, path: '/' }).status(200).json({ message: "User logged out successfully!" })
    } catch (err) {
        console.log(err)
        return res.status(500).json({ message: "Error logging out!" })
    }
}


const uploadApplication = async (req, res) => {
    const user = req.user;
    const resume = req.file;
    const jobId = req.body.jobId;

    if (!user)
        return res.status(401).json({ message: "unauthenticated" });

    if (!jobId)
        return res.status(400).json({ message: "Invalid Job!" });

    if (!resume)
        return res.status(400).json({ message: "Resume is required!" });

    if (resume.mimetype !== "application/pdf")
        return res.status(400).json({ message: "Only PDF files are allowed!" });

    try {
        const [job, alreadyApplied] = await Promise.all([
            Job.findOne({ _id: jobId, status: true }),
            Application.findOne({ jobId, submittedBy: user.id })
        ]);

        if (!job)
            return res.status(404).json({ message: "Job not found!" });

        if (alreadyApplied)
            return res.status(409).json({
                message: "Application can be sent only once!"
            });

        if (!Array.isArray(job.embedding) || job.embedding.length === 0)
            return res.status(500).json({ message: "Job embedding missing!" });

        const filePath = path.resolve(resume.path);

        let buffer;
        try {
            buffer = await fs.promises.readFile(filePath);
        } catch (err) {
            console.error("FILE READ ERROR:", err);
            return res.status(500).json({ message: "Failed to read resume file" });
        }

        let parsedResume;
        try {
            parsedResume = await pdfParse(buffer);
        } catch (err) {
            console.error("PDF PARSE ERROR:", err);
            return res.status(400).json({ message: "Unable to parse resume PDF" });
        }

        const text = parsedResume.text;

        if (!text || text.length < 100)
            return res.status(400).json({
                message: "Invalid or scanned resume PDF"
            });

        const cleanedText = cleanResumeText(text);

        let extracted;
        try {
            extracted = await extractSkillsAndExperience(cleanedText);
        } catch (err) {
            console.error("Extraction error:", err);
            return res.status(500).json({
                message: "Failed to extract resume data"
            });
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

        if (!uploaded?.secure_url)
            return res.status(500).json({ message: "Resume upload failed" });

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

        return res.status(201).json({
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
        });

    } catch (err) {
        console.error("UPLOAD APPLICATION ERROR:", err);

        if (err.code === 11000) {
            return res.status(400).json({
                message: "Application can be sent only once!"
            });
        }

        return res.status(500).json({
            message: "Failed to submit application!"
        });
    } finally {
        if (resume?.path) {
            try {
                if (fs.existsSync(resume.path)) {
                    await fs.promises.unlink(resume.path);
                }
            } catch {
                // Ignore cleanup error if file was already unlinked by uploadOnCloudinary
            }
        }
    }
};


const APPLICATIONS_PER_PAGE = Number(process.env.APPLICATIONS_PER_PAGE) || 10;

const userData = async (req, res) => {
    const user = req.user;
    const page = Math.max(1, Number(req.query.page) || 1);

    if (!user)
        return res.status(401).json({ message: "Unauthenticated!" });

    try {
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

        const applicationCount = stats.totalCount;
        const pageCount = Math.ceil(applicationCount / APPLICATIONS_PER_PAGE) || 1;

        const pagination = {
            applicationCount: stats.totalCount,
            underReviewCount: stats.underReviewCount,
            acceptedCount: stats.acceptedCount,
            rejectedCount: stats.rejectedCount,
            pageCount
        };

        return res.status(200).json({ user: userDataObj, applications: applicationsData, pagination });
    } catch (err) {
        return res.status(500).json({ message: err.message });
    }
};

const userController = {
    registerUser,
    loginUser,
    logoutUser,
    uploadApplication,
    userData
};

module.exports = { userController };