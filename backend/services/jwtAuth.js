const jwt = require('jsonwebtoken');

const SECRET_KEY = process.env.SECRET_KEY;

const createProfile = (entity) => {
    if (!entity) return null;
    const payload = {
        id: entity._id,
        name: entity.name,
        email: entity.email,
        role: entity.role,
    };
    if (entity.userAvatar) payload.userAvatar = entity.userAvatar;
    if (entity.recruiterAvatar) payload.recruiterAvatar = entity.recruiterAvatar;

    return jwt.sign(payload, SECRET_KEY, { expiresIn: '7d' });
};

const getProfile = (token) => {
    if (!token) return null;
    try {
        return jwt.verify(token, SECRET_KEY);
    } catch (err) {
        return null;
    }
};

module.exports = {
    createProfile,
    getProfile,
};
