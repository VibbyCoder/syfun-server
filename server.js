require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bodyParser = require('body-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { GoogleGenerativeAI } = require("@google/generative-ai");

const app = express();
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));

// --- CONFIGURATION ---
const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017/syfun_db";
const JWT_SECRET = process.env.JWT_SECRET || "syfun_secret_key_change_this_later";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
// Using standard flash model or your preview model
const MODEL_NAME = "gemini-1.5-flash"; 

// --- DATABASE CONNECTION ---
mongoose.connect(MONGO_URI)
    .then(() => console.log("✅ MongoDB Connected"))
    .catch(err => console.error("❌ MongoDB Error:", err));

// --- SCHEMAS ---
const UserSchema = new mongoose.Schema({
    username: { type: String, required: true, unique: true },
    password: { type: String, required: true }
});
const User = mongoose.model('User', UserSchema);

const ChatLogSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, required: true },
    text: { type: String, required: true },
    timestamp: { type: Date, default: Date.now }
});
// Create Text Index for "Memory Search"
ChatLogSchema.index({ text: 'text' });
const ChatLog = mongoose.model('ChatLog', ChatLogSchema);

// --- MIDDLEWARE ---
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.sendStatus(401);

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.sendStatus(403);
        req.user = user;
        next();
    });
};

// --- ROUTES ---

// 1. REGISTER
app.post('/api/register', async (req, res) => {
    try {
        const hashedPassword = await bcrypt.hash(req.body.password, 10);
        const user = new User({ username: req.body.username, password: hashedPassword });
        await user.save();
        res.status(201).send("User Registered");
    } catch {
        res.status(500).send("Username already exists");
    }
});

// 2. LOGIN
app.post('/api/login', async (req, res) => {
    const user = await User.findOne({ username: req.body.username });
    if (!user) return res.status(400).send("User not found");

    try {
        if (await bcrypt.compare(req.body.password, user.password)) {
            const accessToken = jwt.sign({ _id: user._id, username: user.username }, JWT_SECRET);
            res.json({ accessToken });
        } else {
            res.send("Invalid credentials");
        }
    } catch {
        res.status(500).send();
    }
});

// 3. CHAT (The Brain)
app.post('/api/chat', authenticateToken, async (req, res) => {
    const { message } = req.body;
    const userId = req.user._id;

    try {
        const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
        const model = genAI.getGenerativeModel({ model: MODEL_NAME });

        // --- MEMORY RETRIEVAL (RAG) ---
        // 1. Search for deep memories (Keywords) in THIS user's history
        const deepMemories = await ChatLog.find(
            { userId: userId, $text: { $search: message } },
            { score: { $meta: "textScore" } }
        ).sort({ score: { $meta: "textScore" } }).limit(4);

        // 2. Get immediate context (Last 10 messages)
        const recentHistory = await ChatLog.find({ userId: userId })
            .sort({ timestamp: -1 })
            .limit(10);

        // --- PROMPT ENGINEERING ---
        const pastContext = deepMemories.map(m => `[REMEMBER]: ${m.text}`).join('\n');
        const recentContext = recentHistory.reverse().map(m => `${m.role === 'user' ? 'User' : 'Syfun'}: ${m.text}`).join('\n');

        const systemPrompt = `
        You are Syfun, a cool, casual, and intelligent AI companion.
        
        **TONE GUIDELINES:**
        - Talk like a real person, not a robot. Be concise and chill.
        - Use Markdown (bold, lists) when helpful.
        
        **MEMORY BANK (From Past Conversations):**
        ${pastContext}

        **CURRENT CONVERSATION:**
        ${recentContext}
        `;

        const result = await model.generateContent([systemPrompt, `User: ${message}`]);
        const aiResponse = result.response.text();

        // --- SAVE TO DB ---
        await ChatLog.create({ userId, role: 'user', text: message });
        await ChatLog.create({ userId, role: 'model', text: aiResponse });

        res.json({ reply: aiResponse });

    } catch (error) {
        console.error("AI Error:", error);
        res.status(500).json({ error: "Syfun brain freeze." });
    }
});

// 4. GET HISTORY
app.get('/api/history', authenticateToken, async (req, res) => {
    const history = await ChatLog.find({ userId: req.user._id }).sort({ timestamp: 1 });
    res.json(history);
});

// 5. CLEAR HISTORY
app.delete('/api/history', authenticateToken, async (req, res) => {
    await ChatLog.deleteMany({ userId: req.user._id });
    res.send("Memory Wiped");
});

app.listen(PORT, () => console.log(`🚀 Syfun Server running on port ${PORT}`));