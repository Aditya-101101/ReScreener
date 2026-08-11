const mongoose = require('mongoose')
const dotenv = require('dotenv')
const path = require('path')
dotenv.config({ path: path.join(__dirname, '.env') })
const MONGO_URI = process.env.MONGO_URI

const ConnectDB = async () => {
    try {
        await mongoose.connect(MONGO_URI);
        console.log("Mongo database connected successfully");
    } catch (err) {
        console.error("Error connecting database: ", err.message);
    }
};

module.exports = { ConnectDB }