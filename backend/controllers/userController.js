const dotenv = require('dotenv');
const User = require('../models/userSchema');
const { createProfile } = require('../services/userAuth');
const { processAndSubmitApplication, getUserDashboardData } = require('../services/applicationService');
dotenv.config();

const validEmail = (email) => {
    const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return regex.test(email);
};

const checkStrength = (password) => {
    const regex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$#!%*?&])[A-Za-z\d@$#!%*?&]{8,}$/;
    return regex.test(password);
};

const registerUser = async (req, res) => {
    const { name, email, password, userAvatar } = req.body;

    if (!name || !email || !password)
        return res.status(400).json({ message: "All fields are required" });

    const normalizedEmail = email.toLowerCase();

    if (!validEmail(normalizedEmail))
        return res.status(400).json({ message: "please enter correct email" });

    if (!checkStrength(password))
        return res.status(400).json({ message: "password too weak or short" });

    if (!userAvatar)
        return res.status(400).json({ message: "User Avatar Required!" });

    try {
        const existingUser = await User.findOne({ email: normalizedEmail });
        if (existingUser)
            return res.status(409).json({ message: "User already exists" });

        const user = await User.create({
            name: name,
            email: normalizedEmail,
            password: password,
            userAvatar: userAvatar
        });

        if (!user)
            return res.status(500).json({ message: "Some error occured" });

        const token = createProfile(user);
        if (!token)
            return res.status(500).json({ message: "some error occured" });

        return res.cookie("token", token, {
            sameSite: process.env.ISPROD ? "none" : "lax",
            secure: process.env.ISPROD,
            httpOnly: true,
            maxAge: 10 * 86400 * 1000
        }).status(201).json({ message: "User created successfully" });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error signing user!" });
    }
};

const loginUser = async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password)
        return res.status(400).json({ message: "All fields are required" });

    const normalizedEmail = email.toLowerCase();

    if (!validEmail(normalizedEmail))
        return res.status(401).json({ message: "please enter correct email" });

    try {
        const existingUser = await User.findOne({ email: normalizedEmail });
        if (!existingUser)
            return res.status(401).json({ message: "please enter correct email or password" });

        const checkPassword = await existingUser.comparePassword(password);

        if (checkPassword) {
            const token = createProfile(existingUser);
            return res.cookie("token", token, {
                sameSite: process.env.ISPROD ? "none" : "lax",
                secure: process.env.ISPROD,
                httpOnly: true,
                maxAge: 10 * 86400 * 1000
            }).status(200).json({ message: "User loggedin successfully" });
        }

        return res.status(401).json({ message: "please enter correct email or password" });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error logging in!" });
    }
};

const logoutUser = async (req, res) => {
    try {
        return res.clearCookie("token", {
            sameSite: process.env.ISPROD ? "none" : "lax",
            secure: process.env.ISPROD,
            httpOnly: true,
            path: '/'
        }).status(200).json({ message: "User logged out successfully!" });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ message: "Error logging out!" });
    }
};

const uploadApplication = async (req, res) => {
    try {
        const result = await processAndSubmitApplication({
            user: req.user,
            resumeFile: req.file,
            jobId: req.body.jobId
        });
        return res.status(201).json(result);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error("UPLOAD APPLICATION ERROR:", err);
        if (err.code === 11000) {
            return res.status(400).json({ message: "Application can be sent only once!" });
        }
        return res.status(500).json({ message: "Failed to submit application!" });
    }
};

const userData = async (req, res) => {
    try {
        const result = await getUserDashboardData({
            user: req.user,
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

const userController = {
    registerUser,
    loginUser,
    logoutUser,
    uploadApplication,
    userData
};

module.exports = { userController };