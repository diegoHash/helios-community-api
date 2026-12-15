ALTER TABLE `users`
  MODIFY COLUMN `passwordHash` VARCHAR(255) NULL,
  ADD COLUMN `sessionPrincipalId` VARCHAR(30) NULL,
  ADD UNIQUE INDEX `users_sessionPrincipalId_key` (`sessionPrincipalId`);
