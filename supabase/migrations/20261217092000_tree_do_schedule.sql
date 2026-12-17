select cron.schedule('tree-do-reminders','* * * * *','select tree_do.tick()');
