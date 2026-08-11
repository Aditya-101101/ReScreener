const axios = require('axios');
const fs = require('fs');
const path = require('path');
const FormData = require('form-data');
const mongoose = require('mongoose');

require('dotenv').config();

const API_BASE = 'http://localhost:3000';

const statsOf = (arr) => {
    if (!arr || arr.length === 0) return { min: 0, median: 0, avg: 0, p95: 0, max: 0 };
    const sorted = [...arr].sort((a, b) => a - b);
    const sum = sorted.reduce((a, b) => a + b, 0);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    const avg = sum / sorted.length;
    const median = sorted[Math.floor(sorted.length * 0.5)];
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    return {
        min: Number(min.toFixed(2)),
        median: Number(median.toFixed(2)),
        avg: Number(avg.toFixed(2)),
        p95: Number(p95.toFixed(2)),
        max: Number(max.toFixed(2)),
    };
};

async function runBenchmark(branchName) {
    console.log(`\n========================================`);
    console.log(`STARTING BENCHMARK FOR BRANCH: ${branchName}`);
    console.log(`========================================\n`);

    await mongoose.connect(process.env.MONGO_URI);
    const User = mongoose.model('user', new mongoose.Schema({}, { strict: false }));
    const Recruiter = mongoose.model('recruiter', new mongoose.Schema({}, { strict: false }));
    const Application = mongoose.model('application', new mongoose.Schema({}, { strict: false }));
    const Job = mongoose.model('job', new mongoose.Schema({}, { strict: false }));

    const userEmail = `bench_user_${Date.now()}@example.com`;
    const recruiterEmail = `bench_recruiter_${Date.now()}@example.com`;
    const password = "Password@123";

    console.log("Setting up benchmark user and recruiter...");
    const client = axios.create({
        baseURL: API_BASE,
        withCredentials: true,
        validateStatus: () => true
    });

    // Register & login user
    let userRes = await client.post('/user/signup', {
        name: "Bench User",
        email: userEmail,
        password: password,
        userAvatar: "userAvatar1"
    });
    let userCookie = userRes.headers['set-cookie']?.[0]?.split(';')[0];
    if (!userCookie) {
        userRes = await client.post('/user/login', { email: userEmail, password });
        userCookie = userRes.headers['set-cookie']?.[0]?.split(';')[0];
    }

    // Register & login recruiter
    let recRes = await client.post('/recruiter/signup', {
        name: "Bench Recruiter",
        email: recruiterEmail,
        password: password,
        recruiterAvatar: "recruiterAvatar1"
    });
    let recruiterCookie = recRes.headers['set-cookie']?.[0]?.split(';')[0];
    if (!recruiterCookie) {
        recRes = await client.post('/recruiter/login', { email: recruiterEmail, password });
        recruiterCookie = recRes.headers['set-cookie']?.[0]?.split(';')[0];
    }

    const userHeaders = { Cookie: userCookie, 'x-benchmark-timing': 'true' };
    const recruiterHeaders = { Cookie: recruiterCookie, 'x-benchmark-timing': 'true' };

    // Get a job ID for testing
    let testJob = await Job.findOne({ status: true });
    if (!testJob) {
        // Create an initial job if none exists
        const form = new FormData();
        form.append("title", "Benchmark Pre-Job");
        form.append("desc", "Benchmark pre-job description for testing purposes.");
        form.append("skillsRequired", JSON.stringify(["javascript", "react", "node"]));
        form.append("experienceRequired", "2");
        const coverPath = path.join(__dirname, 'test_cover.jpg');
        form.append("jobCover", fs.createReadStream(coverPath), {
            filename: 'test_cover.jpg',
            contentType: 'image/jpeg'
        });
        await client.post('/recruiter/createJob', form, {
            headers: { ...recruiterHeaders, ...form.getHeaders() }
        });
        testJob = await Job.findOne({ status: true });
    }
    const jobId = testJob._id.toString();

    console.log(`Using Job ID: ${jobId} for benchmarks.`);

    // --- BENCHMARK FLOW A: RESUME UPLOAD ---
    console.log("\n--- BENCHMARK FLOW A: RESUME UPLOAD (2 Warmups + 20 Runs) ---");
    const resumeUploadResults = {
        total: [], fileAndParse: [], extraction: [], huggingFace: [], cloudinary: [], dbTotal: []
    };

    const runResumeUpload = async (isWarmup = false) => {
        // Clear previous application for this user and job so unique constraint passes
        const currentUser = await User.findOne({ email: userEmail.toLowerCase() });
        if (currentUser) {
            await Application.deleteMany({
                jobId: new mongoose.Types.ObjectId(jobId),
                submittedBy: currentUser._id
            });
        }

        const form = new FormData();
        form.append("jobId", jobId);
        const resumePath = path.join(__dirname, 'test_resume.pdf');
        form.append("resume", fs.createReadStream(resumePath), {
            filename: 'test_resume.pdf',
            contentType: 'application/pdf'
        });

        const t0 = performance.now();
        const res = await client.post('/user/application', form, {
            headers: { ...userHeaders, ...form.getHeaders() }
        });
        const tEnd = performance.now();

        if (res.status !== 201) {
            console.error("Resume upload error status:", res.status, res.data);
            return;
        }

        if (!isWarmup) {
            resumeUploadResults.total.push(tEnd - t0);
            if (res.data._timing) {
                if (res.data._timing.fileAndParse) resumeUploadResults.fileAndParse.push(res.data._timing.fileAndParse);
                if (res.data._timing.extraction) resumeUploadResults.extraction.push(res.data._timing.extraction);
                if (res.data._timing.huggingFace) resumeUploadResults.huggingFace.push(res.data._timing.huggingFace);
                if (res.data._timing.cloudinary) resumeUploadResults.cloudinary.push(res.data._timing.cloudinary);
                if (res.data._timing.dbTotal) resumeUploadResults.dbTotal.push(res.data._timing.dbTotal);
            }
        }
    };

    // Warmups
    await runResumeUpload(true);
    await runResumeUpload(true);
    console.log("Warmups finished for Resume Upload.");

    for (let i = 1; i <= 20; i++) {
        process.stdout.write(`Run ${i}/20... `);
        await runResumeUpload(false);
    }
    console.log(" Done.");

    // --- BENCHMARK FLOW B: JOB CREATION ---
    console.log("\n--- BENCHMARK FLOW B: JOB CREATION (2 Warmups + 20 Runs) ---");
    const jobCreationResults = {
        total: [], huggingFace: [], cloudinary: [], dbWrite: []
    };

    const runJobCreation = async (isWarmup = false, index = 0) => {
        const form = new FormData();
        form.append("title", `Bench Job ${Date.now()} ${index}`);
        form.append("desc", "Benchmark job description length > 20 characters for validation.");
        form.append("skillsRequired", JSON.stringify(["javascript", "node", "mongodb"]));
        form.append("experienceRequired", "3");
        const coverPath = path.join(__dirname, 'test_cover.jpg');
        form.append("jobCover", fs.createReadStream(coverPath), {
            filename: 'test_cover.jpg',
            contentType: 'image/jpeg'
        });

        const t0 = performance.now();
        const res = await client.post('/recruiter/createJob', form, {
            headers: { ...recruiterHeaders, ...form.getHeaders() }
        });
        const tEnd = performance.now();

        if (res.status !== 201) {
            console.error("Job creation error status:", res.status, res.data);
            return;
        }

        if (!isWarmup) {
            jobCreationResults.total.push(tEnd - t0);
            if (res.data._timing) {
                if (res.data._timing.huggingFace) jobCreationResults.huggingFace.push(res.data._timing.huggingFace);
                if (res.data._timing.cloudinary) jobCreationResults.cloudinary.push(res.data._timing.cloudinary);
                if (res.data._timing.dbWrite) jobCreationResults.dbWrite.push(res.data._timing.dbWrite);
            }
        }
    };

    // Warmups
    await runJobCreation(true, -1);
    await runJobCreation(true, -2);
    console.log("Warmups finished for Job Creation.");

    for (let i = 1; i <= 20; i++) {
        process.stdout.write(`Run ${i}/20... `);
        await runJobCreation(false, i);
    }
    console.log(" Done.");

    // --- BENCHMARK FLOW C: USER DASHBOARD ---
    console.log("\n--- BENCHMARK FLOW C: USER DASHBOARD (2 Warmups + 20 Runs) ---");
    const userDashboardResults = [];
    const runUserDashboard = async (isWarmup = false) => {
        const t0 = performance.now();
        const res = await client.get('/user/data?page=1', { headers: userHeaders });
        const tEnd = performance.now();
        if (res.status !== 200) {
            console.error("User dashboard error status:", res.status, res.data);
            return;
        }
        if (!isWarmup) userDashboardResults.push(tEnd - t0);
    };

    await runUserDashboard(true);
    await runUserDashboard(true);
    for (let i = 1; i <= 20; i++) {
        process.stdout.write(`Run ${i}/20... `);
        await runUserDashboard(false);
    }
    console.log(" Done.");

    // --- BENCHMARK FLOW D: RECRUITER DASHBOARD ---
    console.log("\n--- BENCHMARK FLOW D: RECRUITER DASHBOARD (2 Warmups + 20 Runs) ---");
    const recruiterDashboardResults = [];
    const runRecruiterDashboard = async (isWarmup = false) => {
        const t0 = performance.now();
        const res = await client.get('/recruiter/data?page=1', { headers: recruiterHeaders });
        const tEnd = performance.now();
        if (res.status !== 200) {
            console.error("Recruiter dashboard error status:", res.status, res.data);
            return;
        }
        if (!isWarmup) recruiterDashboardResults.push(tEnd - t0);
    };

    await runRecruiterDashboard(true);
    await runRecruiterDashboard(true);
    for (let i = 1; i <= 20; i++) {
        process.stdout.write(`Run ${i}/20... `);
        await runRecruiterDashboard(false);
    }
    console.log(" Done.");

    await mongoose.disconnect();

    const summaryData = {
        branch: branchName,
        resumeUpload: {
            total: statsOf(resumeUploadResults.total),
            fileAndParse: statsOf(resumeUploadResults.fileAndParse),
            extraction: statsOf(resumeUploadResults.extraction),
            huggingFace: statsOf(resumeUploadResults.huggingFace),
            cloudinary: statsOf(resumeUploadResults.cloudinary),
            dbTotal: statsOf(resumeUploadResults.dbTotal),
        },
        jobCreation: {
            total: statsOf(jobCreationResults.total),
            huggingFace: statsOf(jobCreationResults.huggingFace),
            cloudinary: statsOf(jobCreationResults.cloudinary),
            dbWrite: statsOf(jobCreationResults.dbWrite),
        },
        userDashboard: statsOf(userDashboardResults),
        recruiterDashboard: statsOf(recruiterDashboardResults),
    };

    console.log(`\n========================================`);
    console.log(`SUMMARY RESULTS FOR ${branchName}`);
    console.log(`========================================`);
    console.log(JSON.stringify(summaryData, null, 2));

    fs.writeFileSync(path.join(__dirname, `../benchmark_result_${branchName.replace(/\//g, '_')}.json`), JSON.stringify(summaryData, null, 2));
    return summaryData;
}

const targetBranch = process.argv[2] || 'current';
runBenchmark(targetBranch).catch(err => {
    console.error("BENCHMARK ERROR:", err);
    process.exit(1);
});
