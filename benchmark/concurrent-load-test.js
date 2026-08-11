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

async function runConcurrentLoadTest(branchName = 'current') {
    console.log(`\n============================================================`);
    console.log(`CONCURRENT LOAD BENCHMARK (POST /user/application): ${branchName}`);
    console.log(`============================================================\n`);

    if (!process.env.MONGO_URI) {
        console.error("MONGO_URI environment variable missing!");
        process.exit(1);
    }

    await mongoose.connect(process.env.MONGO_URI);
    const User = mongoose.model('user', new mongoose.Schema({}, { strict: false }));
    const Application = mongoose.model('application', new mongoose.Schema({}, { strict: false }));
    const Job = mongoose.model('job', new mongoose.Schema({}, { strict: false }));

    const recruiterEmail = `load_recruiter_${Date.now()}@example.com`;
    const password = "Password@123";

    const client = axios.create({
        baseURL: API_BASE,
        withCredentials: true,
        validateStatus: () => true
    });

    // Register recruiter
    let recRes = await client.post('/recruiter/signup', {
        name: "Load Recruiter",
        email: recruiterEmail,
        password: password,
        recruiterAvatar: "recruiterAvatar1"
    });
    let recruiterCookie = recRes.headers['set-cookie']?.[0]?.split(';')[0];
    if (!recruiterCookie) {
        recRes = await client.post('/recruiter/login', { email: recruiterEmail, password });
        recruiterCookie = recRes.headers['set-cookie']?.[0]?.split(';')[0];
    }

    const recruiterHeaders = { Cookie: recruiterCookie };

    let testJob = await Job.findOne({ status: true });
    if (!testJob) {
        const form = new FormData();
        form.append("title", "Concurrent Load Pre-Job");
        form.append("desc", "Concurrent load pre-job description for testing purposes.");
        form.append("skillsRequired", JSON.stringify(["javascript", "react", "node", "express"]));
        form.append("experienceRequired", "2");
        form.append("jobCover", fs.createReadStream(path.join(__dirname, '../test_cover.jpg')));
        await client.post('/recruiter/createJob', form, {
            headers: { ...recruiterHeaders, ...form.getHeaders() }
        });
        testJob = await Job.findOne({ status: true });
    }
    const jobId = testJob._id.toString();

    const concurrencyLevels = [1, 5, 10, 20];
    const NUM_ROUNDS = 3;
    const benchmarkResults = [];

    // Warmup request
    console.log("Warming up server with initial request...");
    const warmupUserEmail = `warmup_user_${Date.now()}@example.com`;
    let warmupUserRes = await client.post('/user/signup', {
        name: "Warmup User",
        email: warmupUserEmail,
        password: password,
        userAvatar: "userAvatar1"
    });
    let warmupCookie = warmupUserRes.headers['set-cookie']?.[0]?.split(';')[0];
    const formW = new FormData();
    formW.append("jobId", jobId);
    formW.append("resume", fs.createReadStream(path.join(__dirname, '../test_resume.pdf')), {
        filename: 'test_resume.pdf',
        contentType: 'application/pdf'
    });
    await client.post('/user/application', formW, {
        headers: { Cookie: warmupCookie, ...formW.getHeaders() }
    });
    console.log("Warmup complete.\n");

    for (const concurrency of concurrencyLevels) {
        console.log(`\n------------------------------------------------------------`);
        console.log(`Testing Concurrency Level: ${concurrency} (${NUM_ROUNDS} Rounds)`);
        console.log(`------------------------------------------------------------`);

        const levelLatencies = [];
        let totalSuccesses = 0;
        let totalFailures = 0;
        const roundThroughputs = [];

        for (let round = 1; round <= NUM_ROUNDS; round++) {
            console.log(`Starting Round ${round}/${NUM_ROUNDS} for Concurrency ${concurrency}...`);

            // Setup C distinct benchmark users for this round to simulate C concurrent candidates
            const users = [];
            for (let i = 0; i < concurrency; i++) {
                const uniqueId = Math.random().toString(36).substring(2, 9);
                const email = `load_c${concurrency}_r${round}_u${i}_${uniqueId}@example.com`;
                let uRes = await client.post('/user/signup', {
                    name: `User ${concurrency}-${round}-${i}`,
                    email,
                    password,
                    userAvatar: "userAvatar1"
                });
                let cookie = uRes.headers['set-cookie']?.[0]?.split(';')[0];
                if (!cookie) {
                    uRes = await client.post('/user/login', { email, password });
                    cookie = uRes.headers['set-cookie']?.[0]?.split(';')[0];
                }
                users.push({ email, cookie });
            }

            const startTime = performance.now();

            // Execute C requests concurrently using Promise.all
            const promises = users.map(async (u) => {
                const pdfPath = path.join(__dirname, '../test_resume.pdf');
                const form = new FormData();
                form.append("jobId", jobId);
                form.append("resume", fs.createReadStream(pdfPath), {
                    filename: 'test_resume.pdf',
                    contentType: 'application/pdf'
                });

                const reqStart = performance.now();
                const res = await client.post('/user/application', form, {
                    headers: { Cookie: u.cookie, ...form.getHeaders() }
                });
                const reqEnd = performance.now();
                const latency = reqEnd - reqStart;

                return {
                    status: res.status,
                    latency,
                    success: res.status === 201
                };
            });

            const roundResults = await Promise.all(promises);
            const endTime = performance.now();
            const roundDurationMs = endTime - startTime;

            let roundSuccessCount = 0;
            for (const r of roundResults) {
                if (r.success) {
                    levelLatencies.push(r.latency);
                    totalSuccesses++;
                    roundSuccessCount++;
                } else {
                    totalFailures++;
                }
            }

            const throughput = Number(((roundSuccessCount / (roundDurationMs / 1000))).toFixed(2));
            roundThroughputs.push(throughput);

            console.log(`  Round ${round} finished in ${roundDurationMs.toFixed(2)}ms (Throughput: ${throughput} req/sec, Success: ${roundSuccessCount}/${concurrency})`);
        }

        const latStats = statsOf(levelLatencies);
        const avgThroughput = Number((roundThroughputs.reduce((a, b) => a + b, 0) / roundThroughputs.length).toFixed(2));

        const levelSummary = {
            branch: branchName,
            concurrency,
            rounds: NUM_ROUNDS,
            totalRequests: concurrency * NUM_ROUNDS,
            successCount: totalSuccesses,
            failureCount: totalFailures,
            throughputReqSec: avgThroughput,
            latencies: latStats
        };

        benchmarkResults.push(levelSummary);
        console.log(`Concurrency Level ${concurrency} Summary: Median=${latStats.median}ms, P95=${latStats.p95}ms, Avg=${latStats.avg}ms, Throughput=${avgThroughput} req/sec`);
    }

    await mongoose.disconnect();

    console.log(`\n============================================================`);
    console.log(`FINAL CONCURRENT LOAD TEST SUMMARY (${branchName})`);
    console.log(`============================================================`);
    console.table(benchmarkResults.map(r => ({
        Branch: r.branch,
        Concurrency: r.concurrency,
        Median: `${r.latencies.median} ms`,
        P95: `${r.latencies.p95} ms`,
        Average: `${r.latencies.avg} ms`,
        Max: `${r.latencies.max} ms`,
        Throughput: `${r.throughputReqSec} req/sec`,
        Success: r.successCount,
        Failures: r.failureCount
    })));

    const outputPath = path.join(__dirname, `result_concurrent_${branchName.replace(/\//g, '_')}.json`);
    fs.writeFileSync(outputPath, JSON.stringify(benchmarkResults, null, 2));
    console.log(`Saved results to ${outputPath}`);

    return benchmarkResults;
}

if (require.main === module) {
    const branch = process.argv[2] || 'current';
    runConcurrentLoadTest(branch).catch((err) => {
        console.error("CONCURRENT BENCHMARK ERROR:", err);
        process.exit(1);
    });
}

module.exports = { runConcurrentLoadTest };
