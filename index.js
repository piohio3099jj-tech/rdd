import { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits, ChannelType } from 'discord.js';
import WebSocket from 'ws';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ==================== الإعدادات ====================
const ADMIN_ID = '';
const TOKENS_FILE = path.join(__dirname, 'tokens.json');
const RD_TOKENS_FILE = path.join(__dirname, 'rdtokens.json');

// ==================== إدارة العمليات الجارية ====================
const activeConnections = new Map(); // userId -> { ws, interval, status }
const activeRdConnections = new Map(); // userId -> { ws, heartbeatTimer }

// ==================== إنشاء الملفات إذا لم تكن موجودة ====================
if (!fs.existsSync(TOKENS_FILE)) {
    fs.writeFileSync(TOKENS_FILE, JSON.stringify({}, null, 2));
}
if (!fs.existsSync(RD_TOKENS_FILE)) {
    fs.writeFileSync(RD_TOKENS_FILE, JSON.stringify({}, null, 2));
}

// ==================== دوال إدارة التوكنات ====================

/**
 * قراءة التوكنات المحفوظة من الملف
 */
function loadTokens() {
    try {
        const data = fs.readFileSync(TOKENS_FILE, 'utf8');
        return JSON.parse(data);
    } catch (error) {
        return {};
    }
}

/**
 * حفظ التوكنات في الملف
 */
function saveTokens(tokens) {
    fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokens, null, 2));
}

/**
 * إضافة توكن جديد
 */
function addToken(userId, token, status) {
    const tokens = loadTokens();
    tokens[userId] = {
        token: token,
        status: status,
        addedAt: new Date().toISOString(),
        enabled: true,
        failed: false,
        lastError: null
    };
    saveTokens(tokens);
}

/**
 * تحديد التوكن كفاشل
 */
function markTokenAsFailed(userId, error) {
    try {
        const tokens = loadTokens();
        if (tokens[userId]) {
            tokens[userId].failed = true;
            tokens[userId].lastError = error || 'خطأ غير معروف';
            tokens[userId].failedAt = new Date().toISOString();
            saveTokens(tokens);
            console.log(`❌ [${userId}] تم تحديد التوكن كفاشل: ${error}`);
        }
    } catch (err) {
        // تجاهل الأخطاء في الحفظ
    }
}

/**
 * تعطيل التوكن (بدون حذفه)
 */
function disableToken(userId) {
    try {
        const tokens = loadTokens();
        if (tokens[userId]) {
            tokens[userId].enabled = false;
            tokens[userId].disabledAt = new Date().toISOString();
            saveTokens(tokens);
        }
    } catch (err) {
        // تجاهل الأخطاء
    }
}

/**
 * تفعيل التوكن
 */
function enableToken(userId) {
    try {
        const tokens = loadTokens();
        if (tokens[userId]) {
            tokens[userId].enabled = true;
            if (tokens[userId].disabledAt) {
                delete tokens[userId].disabledAt;
            }
            saveTokens(tokens);
        }
    } catch (err) {
        // تجاهل الأخطاء
    }
}

/**
 * إيقاف الاتصال لحساب معين (بدون حذف التوكن)
 */
function stopConnection(userId) {
    const connection = activeConnections.get(userId);
    if (connection) {
        if (connection.ws && connection.ws.readyState === WebSocket.OPEN) {
            connection.ws.close();
        }
        if (connection.interval) {
            clearInterval(connection.interval);
        }
        activeConnections.delete(userId);
        disableToken(userId); // تعطيل بدلاً من الحذف
        return true;
    }
    return false;
}

// ==================== دوال WebSocket ====================

/**
 * دالة الاتصال بـ WebSocket مع إرسال الحالة
 */
async function onliner(token, status, userId) {
    return new Promise((resolve, reject) => {
        try {
            const ws = new WebSocket('wss://gateway.discord.gg/?v=9&encoding=json');
            let heartbeatInterval = null;
            let heartbeatTimer = null;
            let statusUpdateInterval = null;
            let connectionTimeout = null;

            // timeout للاتصال
            connectionTimeout = setTimeout(() => {
                if (ws.readyState !== WebSocket.OPEN) {
                    ws.close();
                    markTokenAsFailed(userId, 'انتهت مهلة الاتصال');
                    reject(new Error('انتهت مهلة الاتصال'));
                }
            }, 30000);

            ws.on('open', () => {
                try {
                    if (connectionTimeout) clearTimeout(connectionTimeout);
                    console.log(`✅ [${userId}] تم الاتصال بـ Discord Gateway`);
                } catch (err) {
                    // تجاهل الأخطاء
                }
            });

            ws.on('message', (data) => {
                try {
                    const message = JSON.parse(data);

                    if (message.op === 10) {
                        try {
                            heartbeatInterval = message.d.heartbeat_interval;

                        // إرسال رسالة المصادقة
                        const auth = {
                            op: 2,
                            d: {
                                token: token,
                                properties: {
                                    $os: 'Windows 10',
                                    $browser: 'Google Chrome',
                                    $device: 'Windows'
                                },
                                presence: {
                                    status: status,
                                    afk: false
                                }
                            }
                        };
                        ws.send(JSON.stringify(auth));

                            // إرسال الحالة مباشرة
                            const presenceUpdate = {
                            op: 3,
                            d: {
                                since: 0,
                                    activities: [],
                                status: status,
                                afk: false
                            }
                        };
                            ws.send(JSON.stringify(presenceUpdate));

                            // إرسال Heartbeat بشكل مستمر
                            heartbeatTimer = setInterval(() => {
                                try {
                                    if (ws.readyState === WebSocket.OPEN) {
                            const heartbeat = {
                                op: 1,
                                d: null
                            };
                            ws.send(JSON.stringify(heartbeat));
                                    }
                                } catch (err) {
                                    // تجاهل الأخطاء
                                }
                        }, heartbeatInterval);

                            // تحديث الحالة كل 30 ثانية
                            statusUpdateInterval = setInterval(() => {
                                try {
                                    if (ws.readyState === WebSocket.OPEN) {
                                        const tokens = loadTokens();
                                        if (!tokens[userId] || tokens[userId].failed || tokens[userId].enabled === false) {
                            ws.close();
                                            return;
                                        }
                                        const currentStatus = tokens[userId]?.status || status;
                                        
                                        const presenceUpdate = {
                                            op: 3,
                                            d: {
                                                since: 0,
                                                activities: [],
                                                status: currentStatus,
                                                afk: false
                                            }
                                        };
                                        ws.send(JSON.stringify(presenceUpdate));
                                    }
                                } catch (err) {
                                    // تجاهل الأخطاء
                                }
                            }, 30000);

                            // حفظ الاتصال
                            activeConnections.set(userId, {
                                ws: ws,
                                interval: statusUpdateInterval,
                                status: status
                            });

                            resolve();
                        } catch (err) {
                            // تجاهل الأخطاء
                        }
                    }

                    if (message.op === 11) {
                        // Heartbeat ACK
                    }

                    // معالجة أخطاء المصادقة
                    if (message.op === 9 || (message.t === 'READY' && message.d && message.d.code === 4004)) {
                        markTokenAsFailed(userId, 'التوكن غير صحيح أو منتهي الصلاحية');
                        ws.close();
                        reject(new Error('التوكن غير صحيح'));
                    }
                } catch (error) {
                    // تجاهل الأخطاء في معالجة الرسالة
                }
            });

            ws.on('error', (error) => {
                try {
                    if (connectionTimeout) clearTimeout(connectionTimeout);
                    if (heartbeatTimer) clearInterval(heartbeatTimer);
                    if (statusUpdateInterval) clearInterval(statusUpdateInterval);
                    
                    const errorMsg = error.message || 'خطأ في الاتصال';
                    markTokenAsFailed(userId, errorMsg);
                reject(error);
                } catch (err) {
                    // تجاهل الأخطاء
                }
            });

            ws.on('close', (code, reason) => {
                try {
                    if (connectionTimeout) clearTimeout(connectionTimeout);
                    if (heartbeatTimer) clearInterval(heartbeatTimer);
                    if (statusUpdateInterval) clearInterval(statusUpdateInterval);
                    
                    activeConnections.delete(userId);
                    
                    // التحقق من كود الإغلاق
                    if (code === 4004 || code === 4001 || code === 4003) {
                        markTokenAsFailed(userId, `كود الإغلاق: ${code}`);
                        return;
                    }
                    
                    // إعادة الاتصال تلقائياً بعد 5 ثوان فقط إذا لم يكن فاشلاً
                    const tokens = loadTokens();
                    if (tokens[userId] && !tokens[userId].failed) {
                        setTimeout(() => {
                            runOnliner(userId, tokens[userId].token, tokens[userId].status).catch(() => {
                                // تجاهل الأخطاء
                            });
                        }, 5000);
                    }
                } catch (err) {
                    // تجاهل الأخطاء
                }
            });
        } catch (error) {
            markTokenAsFailed(userId, error.message);
            reject(error);
        }
    });
}

// ==================== دوال التحقق من التوكن ====================

/**
 * التحقق من صحة التوكن
 */
async function validateToken(token) {
    try {
        const response = await fetch('https://discord.com/api/v9/users/@me', {
            headers: {
                'Authorization': token,
                'Content-Type': 'application/json'
            }
        });

        if (response.status !== 200) {
            return { valid: false, error: 'التوكن غير صحيح أو انتهت صلاحيته' };
        }

        const userInfo = await response.json();
        return { valid: true, userInfo };
    } catch (error) {
        return { valid: false, error: error.message || 'خطأ في التحقق من التوكن' };
    }
}

/**
 * التحقق من التوكن قبل التشغيل
 */
async function checkTokenBeforeStart(userId, token) {
    try {
        const validation = await validateToken(token);
        if (!validation.valid) {
            markTokenAsFailed(userId, validation.error);
            return false;
        }
        return true;
    } catch (error) {
        markTokenAsFailed(userId, error.message);
        return false;
    }
}

// ==================== دوال تشغيل البوت ====================

/**
 * دالة تشغيل البوت للحساب
 */
async function runOnliner(userId, token, status) {
    try {
        // التحقق من وجود اتصال نشط
        if (activeConnections.has(userId)) {
            stopConnection(userId);
            await new Promise(resolve => setTimeout(resolve, 1000));
        }

        // التحقق من التوكن قبل البدء
        const tokens = loadTokens();
        if (!tokens[userId] || tokens[userId].failed || tokens[userId].enabled === false) {
            console.log(`⚠️ [${userId}] التوكن فاشل أو غير موجود أو معطل`);
            return;
        }

        const isValid = await checkTokenBeforeStart(userId, token);
        if (!isValid) {
            console.log(`❌ [${userId}] التوكن فاشل - تم تخطيه`);
            return;
        }

        console.log(`🟢 [${userId}] بدء تشغيل Online Forever - الحالة: ${status}`);
        
        let consecutiveErrors = 0;
        const maxErrors = 5;

    while (true) {
            try {
                const tokens = loadTokens();
                if (!tokens[userId] || tokens[userId].failed || tokens[userId].enabled === false) {
                    console.log(`🛑 [${userId}] تم إيقاف الحساب أو التوكن فاشل أو معطل`);
                    break;
                }

                const currentStatus = tokens[userId].status;
                await onliner(token, currentStatus, userId);
                
                consecutiveErrors = 0; // إعادة تعيين العداد عند النجاح
                
                // الانتظار قبل إعادة الاتصال
                await new Promise(resolve => setTimeout(resolve, 60000));
            } catch (error) {
                consecutiveErrors++;
                
                // إذا فشل 5 مرات متتالية، حدد التوكن كفاشل
                if (consecutiveErrors >= maxErrors) {
                    markTokenAsFailed(userId, `فشل ${maxErrors} مرات متتالية: ${error.message}`);
                    console.log(`❌ [${userId}] تم تحديد التوكن كفاشل بعد ${maxErrors} محاولات`);
                    break;
                }
                
                // الانتظار قبل إعادة المحاولة
                await new Promise(resolve => setTimeout(resolve, 10000));
            }
        }
    } catch (error) {
        // تجاهل جميع الأخطاء
        markTokenAsFailed(userId, error.message);
    }
}

/**
 * تشغيل جميع الحسابات المحفوظة
 */
function startAllAccounts() {
    const tokens = loadTokens();
    const validTokens = Object.keys(tokens).filter(userId => {
        const token = tokens[userId];
        return !token.failed && token.enabled !== false; // تخطي المعطلة والفاشلة
    });
    console.log(`🚀 جاري تشغيل ${validTokens.length} حساب صالح من أصل ${Object.keys(tokens).length}...`);
    
    validTokens.forEach((userId, index) => {
        const { token, status } = tokens[userId];
        setTimeout(() => {
            runOnliner(userId, token, status).catch(() => {
                // تجاهل الأخطاء
            });
        }, 2000 * index);
    });
}

// ==================== دوال إدارة ردود التوكنات ====================

/**
 * قراءة ردود التوكنات من الملف
 */
function loadRdTokens() {
    try {
        const data = fs.readFileSync(RD_TOKENS_FILE, 'utf8');
        return JSON.parse(data);
    } catch (error) {
        return {};
    }
}

/**
 * حفظ ردود التوكنات في الملف
 */
function saveRdTokens(tokens) {
    fs.writeFileSync(RD_TOKENS_FILE, JSON.stringify(tokens, null, 2));
}

/**
 * إضافة رد توكن جديد
 */
function addRdToken(userId, token, keyword, reply) {
    const tokens = loadRdTokens();
    tokens[userId] = {
        token: token,
        keyword: keyword || '', // إذا كان فارغاً، يرد على أي كلمة
        reply: reply,
        addedAt: new Date().toISOString(),
        enabled: true
    };
    saveRdTokens(tokens);
}

/**
 * تعطيل رد التوكن
 */
function disableRdToken(userId) {
    try {
        const tokens = loadRdTokens();
        if (tokens[userId]) {
            tokens[userId].enabled = false;
            tokens[userId].disabledAt = new Date().toISOString();
            saveRdTokens(tokens);
        }
        
        // إيقاف الاتصال
        const connection = activeRdConnections.get(userId);
        if (connection) {
            if (connection.ws && connection.ws.readyState === WebSocket.OPEN) {
                connection.ws.close();
            }
            if (connection.heartbeatTimer) {
                clearInterval(connection.heartbeatTimer);
            }
            activeRdConnections.delete(userId);
        }
    } catch (err) {
        // تجاهل الأخطاء
    }
}

/**
 * بدء مراقبة رسائل DM لحساب معين
 */
async function startRdMonitoring(userId, token, keyword, reply) {
    return new Promise((resolve, reject) => {
        try {
            const ws = new WebSocket('wss://gateway.discord.gg/?v=9&encoding=json');
            let heartbeatInterval = null;
            let heartbeatTimer = null;
            let connectionTimeout = null;

            connectionTimeout = setTimeout(() => {
                if (ws.readyState !== WebSocket.OPEN) {
                    ws.close();
                    reject(new Error('انتهت مهلة الاتصال'));
                }
            }, 30000);

            ws.on('open', () => {
                try {
                    if (connectionTimeout) clearTimeout(connectionTimeout);
                    console.log(`💬 [${userId}] تم الاتصال لمراقبة DM`);
                } catch (err) {
                    // تجاهل الأخطاء
                }
            });

            ws.on('message', (data) => {
                try {
                    const message = JSON.parse(data);

                    if (message.op === 10) {
                        heartbeatInterval = message.d.heartbeat_interval;

                        // إرسال رسالة المصادقة
                        const auth = {
                            op: 2,
                            d: {
                                token: token,
                                properties: {
                                    $os: 'Windows 10',
                                    $browser: 'Google Chrome',
                                    $device: 'Windows'
                                },
                                intents: 32767 // جميع الـ intents
                            }
                        };
                        ws.send(JSON.stringify(auth));

                        // إرسال Heartbeat بشكل مستمر
                        heartbeatTimer = setInterval(() => {
                            try {
                                if (ws.readyState === WebSocket.OPEN) {
                                    const heartbeat = {
                                        op: 1,
                                        d: null
                                    };
                                    ws.send(JSON.stringify(heartbeat));
                                }
                            } catch (err) {
                                // تجاهل الأخطاء
                            }
                        }, heartbeatInterval);

                        // حفظ الاتصال
                        activeRdConnections.set(userId, {
                            ws: ws,
                            heartbeatTimer: heartbeatTimer
                        });

                        resolve();
                    }

                    if (message.op === 11) {
                        // Heartbeat ACK
                    }

                    // معالجة رسائل MESSAGE_CREATE
                    if (message.t === 'MESSAGE_CREATE' && message.d) {
                        const msg = message.d;
                        
                        // التحقق من أن الرسالة في DM
                        // في Discord Gateway، رسائل DM تأتي بدون guild_id
                        if (msg.channel_id && msg.author && msg.content && !msg.guild_id) {
                            // الحصول على معلومات صاحب الحساب
                            getUserInfoFromToken(token).then(owner => {
                                if (owner && msg.author.id !== owner.id) {
                                    // التحقق من الكلمة
                                    const messageContent = msg.content.toLowerCase();
                                    const keywordLower = keyword ? keyword.toLowerCase() : '';
                                    
                                    // إذا كان الكلمة فارغة أو موجودة في الرسالة
                                    if (!keywordLower || messageContent.includes(keywordLower)) {
                                        // إرسال الرد في الخاص
                                        sendDMWithToken(token, msg.author.id, reply).then(sent => {
                                            if (sent) {
                                                console.log(`💬 [${userId}] تم إرسال رد تلقائي لـ ${msg.author.id}`);
                                            }
                                        }).catch(() => {
                                            // تجاهل الأخطاء
                                        });
                                    }
                                }
                            }).catch(() => {
                                // تجاهل الأخطاء
                            });
                        }
                    }
                } catch (error) {
                    // تجاهل الأخطاء
                }
            });

            ws.on('error', (error) => {
                try {
                    if (connectionTimeout) clearTimeout(connectionTimeout);
                    if (heartbeatTimer) clearInterval(heartbeatTimer);
                    activeRdConnections.delete(userId);
                    reject(error);
                } catch (err) {
                    // تجاهل الأخطاء
                }
            });

            ws.on('close', (code, reason) => {
                try {
                    if (connectionTimeout) clearTimeout(connectionTimeout);
                    if (heartbeatTimer) clearInterval(heartbeatTimer);
                    activeRdConnections.delete(userId);
                    
                    // إعادة الاتصال تلقائياً
                    const tokens = loadRdTokens();
                    if (tokens[userId] && tokens[userId].enabled) {
                        setTimeout(() => {
                            startRdMonitoring(userId, tokens[userId].token, tokens[userId].keyword, tokens[userId].reply).catch(() => {
                                // تجاهل الأخطاء
                            });
                        }, 5000);
                    }
                } catch (err) {
                    // تجاهل الأخطاء
                }
            });
        } catch (error) {
            reject(error);
        }
    });
}

/**
 * الحصول على معلومات المستخدم من التوكن
 */
async function getUserInfoFromToken(token) {
    try {
        const response = await fetch('https://discord.com/api/v9/users/@me', {
            headers: {
                'Authorization': token,
                'Content-Type': 'application/json'
            }
        });

        if (response.ok) {
            return await response.json();
        }
        return null;
    } catch (error) {
        return null;
    }
}

/**
 * إنشاء أو الحصول على DM Channel
 */
async function getOrCreateDMChannel(token, userId) {
    try {
        const response = await fetch('https://discord.com/api/v9/users/@me/channels', {
            method: 'POST',
            headers: {
                'Authorization': token,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                recipient_id: userId
            })
        });

        if (response.ok) {
            const data = await response.json();
            return data.id;
        }
        return null;
    } catch (error) {
        return null;
    }
}

/**
 * إرسال رسالة في الخاص باستخدام User Token
 */
async function sendDMWithToken(token, userId, reply) {
    try {
        // الحصول على أو إنشاء DM Channel
        const dmChannelId = await getOrCreateDMChannel(token, userId);
        if (!dmChannelId) {
            return false;
        }

        // إرسال الرسالة
        const response = await fetch(`https://discord.com/api/v9/channels/${dmChannelId}/messages`, {
            method: 'POST',
            headers: {
                'Authorization': token,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                content: reply
            })
        });

        return response.ok;
    } catch (error) {
        return false;
    }
}

// ==================== Discord Bot Client ====================

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages
    ]
});

// ==================== أحداث البوت ====================

/**
 * بدء مراقبة جميع حسابات الرد التلقائي
 */
function startAllRdAccounts() {
    const rdTokens = loadRdTokens();
    const validRdTokens = Object.keys(rdTokens).filter(userId => {
        const rdToken = rdTokens[userId];
        return rdToken.enabled && rdToken.token;
    });
    console.log(`💬 جاري بدء مراقبة ${validRdTokens.length} حساب للرد التلقائي...`);
    
    validRdTokens.forEach((userId, index) => {
        const { token, keyword, reply } = rdTokens[userId];
        setTimeout(() => {
            startRdMonitoring(userId, token, keyword, reply).catch(() => {
                // تجاهل الأخطاء
            });
        }, 2000 * index);
    });
}

/**
 * حدث عند جاهزية البوت
 */
client.once('ready', () => {
    console.log(`✅ البوت جاهز: ${client.user.tag}`);
    startAllAccounts();
    startAllRdAccounts();
});

/**
 * معالجة الرسائل (الأوامر والرد التلقائي)
 */
client.on('messageCreate', async (message) => {
    try {
        if (message.author.bot) return;

        const isAdmin = ADMIN_ID ? message.author.id === ADMIN_ID : message.author.id === client.user.id || message.member?.permissions.has(PermissionFlagsBits.Administrator);

        // معالجة الأوامر أولاً

        if (message.content === '-sendpanel') {
            if (!isAdmin) {
                return message.reply('يا شيخ ماتقدر تستخدم الامر  ذا يا حلو ؟؟');
            }

            const embed = new EmbedBuilder()
                .setTitle('🟢 تخلي حسابك شغال دايما 24 ساعه')
                .setDescription('اضغط علئ الزر الي تحت عن تبدا تشغل النظام')
                .setColor(0x1E3A8A)
                .setTimestamp();

            const startButton = new ButtonBuilder()
                .setCustomId('start_online_forever')
                .setLabel('🚀 تشغيل')
                .setStyle(ButtonStyle.Primary);

            const stopButton = new ButtonBuilder()
                .setCustomId('stop_online_forever')
                .setLabel('⛔ إطفاء')
                .setStyle(ButtonStyle.Danger);

            const row = new ActionRowBuilder().addComponents(startButton, stopButton);

            await message.channel.send({ embeds: [embed], components: [row] });
        }

        if (message.content === '-sendrd') {
            if (!isAdmin) {
                return message.reply('يا شيخ ماتقدر تستخدم الامر  ذا يا حلو ؟؟');
            }

            const embed = new EmbedBuilder()
                .setTitle('💬 نظام الرد التلقائي')
                .setDescription('اضغط علئ زر تفعيل عشان تفعل الرد التلقائى يا حلو\n\n⚠️ **تنويه:**اذا بغيته يرد علئ كلمه تنرسل لك بالخااص، اترك حقل الكلمة فارغاً')
                .setColor(0x1E3A8A)
                .setTimestamp();

            const startButton = new ButtonBuilder()
                .setCustomId('start_auto_reply')
                .setLabel('🚀 تفعيل')
                .setStyle(ButtonStyle.Primary);

            const stopButton = new ButtonBuilder()
                .setCustomId('stop_auto_reply')
                .setLabel('⛔ إطفاء')
                .setStyle(ButtonStyle.Danger);

            const row = new ActionRowBuilder().addComponents(startButton, stopButton);

            await message.channel.send({ embeds: [embed], components: [row] });
            return; // لا نتابع للرد التلقائي بعد معالجة الأمر
        }

        // لا نحتاج لمعالجة الرد التلقائي هنا لأننا نستخدم WebSocket
    } catch (error) {
        // تجاهل جميع الأخطاء
    }
});

/**
 * معالجة الأزرار
 */
client.on('interactionCreate', async (interaction) => {
    if (!interaction.isButton()) return;

    try {
        if (interaction.customId === 'start_online_forever') {
            try {
                const modal = new ModalBuilder()
                    .setCustomId('online_forever_modal')
                    .setTitle('⚙️ إعداد Online Forever');

                const tokenInput = new TextInputBuilder()
                    .setCustomId('user_token')
                    .setLabel('🔑 توكن حسابك')
                    .setStyle(TextInputStyle.Short)
                    .setPlaceholder('ضع توكن حسابك هنا')
                    .setRequired(true);

                const statusInput = new TextInputBuilder()
                    .setCustomId('user_status')
                    .setLabel('📊 نوع الحالة (online أو idle)')
                    .setStyle(TextInputStyle.Short)
                    .setPlaceholder('online أو idle')
                    .setRequired(true)
                    .setMaxLength(10);

                const tokenRow = new ActionRowBuilder().addComponents(tokenInput);
                const statusRow = new ActionRowBuilder().addComponents(statusInput);

                modal.addComponents(tokenRow, statusRow);

                await interaction.showModal(modal);
            } catch (error) {
                console.error('خطأ في عرض Modal:', error);
                try {
                    if (interaction.deferred || interaction.replied) {
                        await interaction.editReply('❌ حدث خطأ في فتح النموذج');
                    } else {
                        await interaction.reply({ content: '❌ حدث خطأ في فتح النموذج', ephemeral: true });
                    }
                } catch (err) {
                    // تجاهل الأخطاء
                }
            }
        }

        if (interaction.customId === 'stop_online_forever') {
            try {
                await interaction.deferReply({ ephemeral: true });

                const userId = interaction.user.id;
                const tokens = loadTokens();

                if (!tokens[userId]) {
                    return interaction.editReply('⚠️ ليس لديك حساب مفعّل');
                }

                const stopped = stopConnection(userId);
                
                if (stopped) {
                    const successEmbed = new EmbedBuilder()
                        .setTitle('✅ تم الإطفاء بنجاح')
                        .setDescription('تم إيقاف النظام عن حسابك')
                        .setColor(0x1E3A8A)
                        .setTimestamp();

                    try {
                        await interaction.user.send({ embeds: [successEmbed] });
                        await interaction.editReply('✅ تم إرسال النتيجة في الخاص');
                    } catch (error) {
                        await interaction.editReply('✅ تم الإطفاء بنجاح');
                    }
                } else {
                    await interaction.editReply('⚠️ لا يوجد اتصال نشط');
                }
            } catch (error) {
                try {
                    await interaction.editReply('❌ حدث خطأ، يرجى المحاولة مرة أخرى');
                } catch (err) {
                    // تجاهل الأخطاء
                }
            }
        }

        if (interaction.customId === 'start_auto_reply') {
            try {
                const modal = new ModalBuilder()
                    .setCustomId('auto_reply_modal')
                    .setTitle('⚙️ إعداد الرد التلقائي');

                const tokenInput = new TextInputBuilder()
                    .setCustomId('rd_token')
                    .setLabel('🔑 توكن حسابك')
                    .setStyle(TextInputStyle.Short)
                    .setPlaceholder('ضع توكن حسابك هنا')
                    .setRequired(true);

                const keywordInput = new TextInputBuilder()
                    .setCustomId('rd_keyword')
                    .setLabel('🔍 الكلمة (فارغ = أي كلمة)')
                    .setStyle(TextInputStyle.Short)
                    .setPlaceholder('اتركه فارغاً للرد على أي كلمة')
                    .setRequired(false);

                const replyInput = new TextInputBuilder()
                    .setCustomId('rd_reply')
                    .setLabel('💬 الرد الذي سيتم إرساله')
                    .setStyle(TextInputStyle.Paragraph)
                    .setPlaceholder('ضع الرد هنا')
                    .setRequired(true)
                    .setMaxLength(2000);

                const tokenRow = new ActionRowBuilder().addComponents(tokenInput);
                const keywordRow = new ActionRowBuilder().addComponents(keywordInput);
                const replyRow = new ActionRowBuilder().addComponents(replyInput);

                modal.addComponents(tokenRow, keywordRow, replyRow);

                await interaction.showModal(modal);
            } catch (error) {
                console.error('خطأ في عرض Modal:', error);
                try {
                    if (interaction.deferred || interaction.replied) {
                        await interaction.editReply('❌ حدث خطأ في فتح النموذج');
                    } else {
                        await interaction.reply({ content: '❌ حدث خطأ في فتح النموذج', ephemeral: true });
                    }
                } catch (err) {
                    // تجاهل الأخطاء
                }
            }
        }

        if (interaction.customId === 'stop_auto_reply') {
            try {
                await interaction.deferReply({ ephemeral: true });

                const userId = interaction.user.id;
                const rdTokens = loadRdTokens();

                if (!rdTokens[userId]) {
                    return interaction.editReply('⚠️ ليس لديك نظام رد مفعّل');
                }

                disableRdToken(userId);
                
                const successEmbed = new EmbedBuilder()
                    .setTitle('✅ تم الإطفاء بنجاح')
                    .setDescription('تم إيقاف نظام الرد التلقائي عن حسابك')
                    .setColor(0x1E3A8A)
                    .setTimestamp();

                try {
                    await interaction.user.send({ embeds: [successEmbed] });
                    await interaction.editReply('✅ تم إرسال النتيجة في الخاص');
                } catch (error) {
                    await interaction.editReply('✅ تم الإطفاء بنجاح');
                }
            } catch (error) {
                try {
                    await interaction.editReply('❌ حدث خطأ، يرجى المحاولة مرة أخرى');
                } catch (err) {
                    // تجاهل الأخطاء
                }
            }
        }
    } catch (error) {
        console.error('خطأ في معالجة الأزرار:', error);
        try {
            if (!interaction.replied && !interaction.deferred) {
                await interaction.reply({ content: '❌ حدث خطأ غير متوقع', ephemeral: true });
            }
        } catch (err) {
            // تجاهل الأخطاء
        }
    }
});

/**
 * معالجة Modals
 */
client.on('interactionCreate', async (interaction) => {
    if (!interaction.isModalSubmit()) return;

    if (interaction.customId === 'online_forever_modal') {
        try {
            await interaction.deferReply({ ephemeral: true });

            const token = interaction.fields.getTextInputValue('user_token');
            const status = interaction.fields.getTextInputValue('user_status').toLowerCase();

            if (status !== 'online' && status !== 'idle') {
                return interaction.editReply('❌ نوع الحالة يجب أن يكون `online` أو `idle` فقط!');
            }

            const validation = await validateToken(token);
            
            if (!validation.valid) {
                return interaction.editReply(`❌ فشل التحقق من التوكن: ${validation.error}`);
            }

            const userId = interaction.user.id;
            const username = validation.userInfo.username;

            // إذا كان التوكن موجوداً، قم بتفعيله وتحديثه
            const tokens = loadTokens();
            if (tokens[userId]) {
                tokens[userId].token = token;
                tokens[userId].status = status;
                tokens[userId].enabled = true;
                tokens[userId].failed = false;
                tokens[userId].lastError = null;
                if (tokens[userId].disabledAt) {
                    delete tokens[userId].disabledAt;
                }
                saveTokens(tokens);
            } else {
                addToken(userId, token, status);
            }

            const successEmbed = new EmbedBuilder()
                .setTitle('✅ تم بنجاح!')
                .setDescription(`تم تفعيل Online Forever لحسابك **${username}**\n\n📊 الحالة: **${status}**`)
                .setColor(0x1E3A8A)
                .setTimestamp();

            try {
                await interaction.user.send({ embeds: [successEmbed] });
                await interaction.editReply('✅ تم إرسال النتيجة في الخاص');
            } catch (error) {
                await interaction.editReply('✅ تم الحفظ بنجاح، لكن لم أتمكن من إرسال رسالة في الخاص. تأكد من أن الخاص مفتوح');
            }

            runOnliner(userId, token, status).catch(() => {
                // تجاهل الأخطاء
            });
        } catch (error) {
            try {
                await interaction.editReply('❌ حدث خطأ، يرجى المحاولة مرة أخرى');
            } catch (err) {
                // تجاهل الأخطاء
            }
        }
    }

    if (interaction.customId === 'auto_reply_modal') {
        try {
            await interaction.deferReply({ ephemeral: true });

            const token = interaction.fields.getTextInputValue('rd_token');
            const keyword = interaction.fields.getTextInputValue('rd_keyword').trim();
            const reply = interaction.fields.getTextInputValue('rd_reply');

            if (!reply) {
                return interaction.editReply('❌ يجب إدخال الرد!');
            }

            const validation = await validateToken(token);
            
            if (!validation.valid) {
                return interaction.editReply(`❌ فشل التحقق من التوكن: ${validation.error}`);
            }

            const userId = interaction.user.id;
            const username = validation.userInfo.username;

            // إذا كان التوكن موجوداً، قم بتفعيله وتحديثه
            const rdTokens = loadRdTokens();
            if (rdTokens[userId]) {
                rdTokens[userId].token = token;
                rdTokens[userId].keyword = keyword;
                rdTokens[userId].reply = reply;
                rdTokens[userId].enabled = true;
                if (rdTokens[userId].disabledAt) {
                    delete rdTokens[userId].disabledAt;
                }
                saveRdTokens(rdTokens);
            } else {
                addRdToken(userId, token, keyword, reply);
            }

            const keywordText = keyword ? `**${keyword}**` : '**أي كلمة**';
            const successEmbed = new EmbedBuilder()
                .setTitle('✅ تم بنجاح!')
                .setDescription(`تم تفعيل نظام الرد التلقائي لحسابك **${username}**\n\n🔍 الكلمة: ${keywordText}\n💬 الرد: **${reply}**`)
                .setColor(0x1E3A8A)
                .setTimestamp();

            try {
                await interaction.user.send({ embeds: [successEmbed] });
                await interaction.editReply('✅ تم إرسال النتيجة في الخاص');
            } catch (error) {
                await interaction.editReply('✅ تم الحفظ بنجاح، لكن لم أتمكن من إرسال رسالة في الخاص. تأكد من أن الخاص مفتوح');
            }

            // بدء مراقبة DM
            startRdMonitoring(userId, token, keyword, reply).catch(() => {
                // تجاهل الأخطاء
            });
        } catch (error) {
            try {
                await interaction.editReply('❌ حدث خطأ، يرجى المحاولة مرة أخرى');
            } catch (err) {
                // تجاهل الأخطاء
            }
        }
    }
});

// ==================== خادم Express ====================

/**
 * خادم Express للحفاظ على التشغيل
 */
function startKeepAliveServer() {
    const app = express();
    const PORT = 8080;

    app.get('/', (req, res) => {
        res.send('<meta http-equiv="refresh" content="0; URL=https://google.com"/>');
    });

    app.listen(PORT, () => {
        console.log(`🌐 خادم Keep-Alive يعمل على المنفذ: ${PORT}`);
    });
}

// ==================== البداية ====================

/**
 * دالة البداية الرئيسية
 */
async function main() {
    console.log('🚀 جاري بدء Online Forever Bot...\n');
    
    startKeepAliveServer();
    await client.login(process.env.token);
}

main().catch(error => {
    console.error('❌ خطأ حرج:', error);
    // إعادة المحاولة بدلاً من الإنهاء
    setTimeout(() => {
        main().catch(() => {
            // تجاهل الأخطاء
        });
    }, 10000);
});
