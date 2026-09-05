// PM2 ecosystem config — keeps the WhatsApp AI bot alive 24/7.
// Start with:  npm run pm2:start
// Status:      npm run pm2:status
// Logs:        npm run pm2:logs
// Restart:     npm run pm2:restart
module.exports = {
  apps: [
    {
      name: 'whatsapp-ai-bot',
      script: 'server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true, // restart automatically if the process crashes/exits
      max_memory_restart: '512M',
      watch: false,
      env: { NODE_ENV: 'production' },
      out_file: './logs/pm2-out.log',
      error_file: './logs/pm2-error.log',
      merge_logs: true,
      time: true, // prefix PM2 log lines with a timestamp
    },
  ],
};

