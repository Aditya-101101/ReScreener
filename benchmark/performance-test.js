const path = require('path');
module.paths.push(path.join(__dirname, '../backend/node_modules'));

const axios = require('axios');
const fs = require('fs');
const FormData = require('form-data');
const mongoose = require('mongoose');

require('dotenv').config({ path: path.join(__dirname, '../backend/.env') });

const API_BASE = process.env.API_BASE || 'http://localhost:3000';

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

async function runPerformanceTest(branchName = 'current') {
    console.log(`\n========================================`);
    console.log(`SINGLE-REQUEST BENCHMARK: ${branchName}`);
    console.log(`========================================\n`);

    if (!process.env.MONGO_URI) {
        console.error("MONGO_URI environment variable missing!");
        process.exit(1);
    }

    await mongoose.connect(process.env.MONGO_URI);
    const User = mongoose.model('user', new mongoose.Schema({}, { strict: false }));
    const Application = mongoose.model('application', new mongoose.Schema({}, { strict: false }));
    const Job = mongoose.model('job', new mongoose.Schema({}, { strict: false }));

    const userEmail = `perf_user_${Date.now()}@example.com`;
    const recruiterEmail = `perf_recruiter_${Date.now()}@example.com`;
    const password = "Password@123";

    const client = axios.create({
        baseURL: API_BASE,
        withCredentials: true,
        validateStatus: () => true
    });

    // Register user
    let userRes = await client.post('/user/signup', {
        name: "Perf User",
        email: userEmail,
        password: password,
        userAvatar: "userAvatar1"
    });
    let userCookie = userRes.headers['set-cookie']?.[0]?.split(';')[0];
    if (!userCookie) {
        userRes = await client.post('/user/login', { email: userEmail, password });
        userCookie = userRes.headers['set-cookie']?.[0]?.split(';')[0];
    }

    // Register recruiter
    let recRes = await client.post('/recruiter/signup', {
        name: "Perf Recruiter",
        email: recruiterEmail,
        password: password,
        recruiterAvatar: "recruiterAvatar1"
    });
    let recruiterCookie = recRes.headers['set-cookie']?.[0]?.split(';')[0];
    if (!recruiterCookie) {
        recRes = await client.post('/recruiter/login', { email: recruiterEmail, password });
        recruiterCookie = recRes.headers['set-cookie']?.[0]?.split(';')[0];
    }

    const userHeaders = { Cookie: userCookie };
    const recruiterHeaders = { Cookie: recruiterCookie };

    let testJob = await Job.findOne({ status: true });
    if (!testJob) {
        const form = new FormData();
        form.append("title", "Benchmark Pre-Job");
        form.append("desc", "Benchmark pre-job description for performance testing.");
        form.append("skillsRequired", JSON.stringify(["javascript", "react", "node"]));
        form.append("experienceRequired", "2");
        form.append("jobCover", fs.createReadStream(path.join(__dirname, '../test_cover.jpg')));
        await client.post('/recruiter/createJob', form, {
            headers: { ...recruiterHeaders, ...form.getHeaders() }
        });
        testJob = await Job.findOne({ status: true });
    }
    const jobId = testJob._id.toString();

    // 1. Resume Upload Benchmark
    console.log("--- Flow A: Resume Upload (2 Warmups + 20 Runs) ---");
    const resumeUploadLatencies = [];
    const runResumeUpload = async (isWarmup = false) => {
        const runUserEmail = `perf_upload_${Date.now()}_${Math.random().toString(36).slice(2)}@example.com`;
        let uRes = await client.post('/user/signup', {
            name: "Perf Upload User",
            email: runUserEmail,
            password: password,
            userAvatar: "userAvatar1"
        });
        const runCookie = uRes.headers['set-cookie']?.[0]?.split(';')[0];

        const pdfPath = path.join(__dirname, '../test_resume.pdf');
        const form = new FormData();
        form.append("jobId", jobId);
        form.append("resume", fs.createReadStream(pdfPath), {
            filename: 'test_resume.pdf',
            contentType: 'application/pdf'
        });

        const t0 = performance.now();
        const res = await client.post('/user/application', form, {
            headers: { Cookie: runCookie, ...form.getHeaders() }
        });
        const tEnd = performance.now();

        if (res.status === 201) {
            if (!isWarmup) resumeUploadLatencies.push(tEnd - t0);
        } else {
            console.error("\nUpload Error:", res.status, res.data);
        }
    };

    await runResumeUpload(true);
    await runResumeUpload(true);
    for (let i = 1; i <= 20; i++) {
        process.stdout.write(`Run ${i}/20... `);
        await runResumeUpload(false);
    }
    console.log(" Done.");

    // 2. Job Creation Benchmark
    console.log("\n--- Flow B: Job Creation (2 Warmups + 20 Runs) ---");
    const jobCreationLatencies = [];
    const runJobCreation = async (isWarmup = false, idx = 0) => {
        const form = new FormData();
        form.append("title", `Bench Job ${Date.now()} ${idx}`);
        form.append("desc", "Benchmark job description length > 20 characters for validation.");
        form.append("skillsRequired", JSON.stringify(["javascript", "node", "mongodb"]));
        form.append("experienceRequired", "3");
        form.append("jobCover", fs.createReadStream(path.join(__dirname, '../test_cover.jpg')));

        const t0 = performance.now();
        const res = await client.post('/recruiter/createJob', form, {
            headers: { ...recruiterHeaders, ...form.getHeaders() }
        });
        const tEnd = performance.now();

        if (res.status === 201 && !isWarmup) {
            jobCreationLatencies.push(tEnd - t0);
        }
    };

    await runJobCreation(true, -1);
    await runJobCreation(true, -2);
    for (let i = 1; i <= 20; i++) {
        process.stdout.write(`Run ${i}/20... `);
        await runJobCreation(false, i);
    }
    console.log(" Done.");

    // 3. User Dashboard Benchmark
    console.log("\n--- Flow C: User Dashboard (2 Warmups + 20 Runs) ---");
    const userDashboardLatencies = [];
    const runUserDashboard = async (isWarmup = false) => {
        const t0 = performance.now();
        const res = await client.get('/user/data?page=1', { headers: userHeaders });
        const tEnd = performance.now();
        if (res.status === 200 && !isWarmup) {
            userDashboardLatencies.push(tEnd - t0);
        }
    };

    await runUserDashboard(true);
    await runUserDashboard(true);
    for (let i = 1; i <= 20; i++) {
        process.stdout.write(`Run ${i}/20... `);
        await runUserDashboard(false);
    }
    console.log(" Done.");

    // 4. Recruiter Dashboard Benchmark
    console.log("\n--- Flow D: Recruiter Dashboard (2 Warmups + 20 Runs) ---");
    const recruiterDashboardLatencies = [];
    const runRecruiterDashboard = async (isWarmup = false) => {
        const t0 = performance.now();
        const res = await client.get('/recruiter/data?page=1', { headers: recruiterHeaders });
        const tEnd = performance.now();
        if (res.status === 200 && !isWarmup) {
            recruiterDashboardLatencies.push(tEnd - t0);
        }
    };

    await runRecruiterDashboard(true);
    await runRecruiterDashboard(true);
    for (let i = 1; i <= 20; i++) {
        process.stdout.write(`Run ${i}/20... `);
        await runRecruiterDashboard(false);
    }
    console.log(" Done.");

    await mongoose.disconnect();

    const results = {
        branch: branchName,
        timestamp: new Date().toISOString(),
        resumeUpload: statsOf(resumeUploadLatencies),
        jobCreation: statsOf(jobCreationLatencies),
        userDashboard: statsOf(userDashboardLatencies),
        recruiterDashboard: statsOf(recruiterDashboardLatencies),
    };

    console.log(`\n========================================`);
    console.log(`RESULTS SUMMARY (${branchName})`);
    console.log(`========================================`);
    console.log(JSON.stringify(results, null, 2));

    const outputPath = path.join(__dirname, `result_single_${branchName.replace(/\//g, '_')}.json`);
    fs.writeFileSync(outputPath, JSON.stringify(results, null, 2));
    console.log(`Saved results to ${outputPath}`);

    return results;
}

if (require.main === module) {
    const branch = process.argv[2] || 'current';
    runPerformanceTest(branch).catch((err) => {
        console.error("BENCHMARK ERROR:", err);
        process.exit(1);
    });
}

module.exports = { runPerformanceTest };
