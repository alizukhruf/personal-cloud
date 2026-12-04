import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../lib/activity.js';
import { badRequest, forbidden } from '../lib/errors.js';
import {
  changeLockerPin,
  deleteLockerFile,
  issueLockerToken,
  listLockerFiles,
  lockerInfo,
  moveFilesToLocker,
  recoverLockerFiles,
  renameLockerFile,
  requireLockerToken,
  restoreLockerFile,
  verifyLockerPin,
} from '../lib/locker.js';

const router = Router();
router.use(requireAuth);

function tokenFrom(req) {
  return req.get('x-locker-token') || req.query.locker || req.body?.lockerToken || '';
}

function requireAdmin(req) {
  if (req.user?.role !== 'admin') {
    throw forbidden('Only the cloud administrator can change the locker PIN.', 'admin_only');
  }
}

router.get('/', (req, res, next) => {
  try {
    res.json({ locker: lockerInfo(req.user.id) });
  } catch (error) {
    next(error);
  }
});

router.post('/unlock', (req, res, next) => {
  try {
    const pin = String(req.body?.pin || '').trim();
    if (!verifyLockerPin(pin)) {
      throw badRequest('Incorrect PIN.', 'locker_pin_invalid');
    }
    const issued = issueLockerToken(req.user.id);
    logActivity({
      userId: req.user.id,
      action: 'locker_unlock',
      itemType: 'system',
      itemName: 'Locker',
    });
    res.json({
      ...issued,
      locker: lockerInfo(req.user.id),
      message: 'Locker unlocked.',
    });
  } catch (error) {
    next(error);
  }
});

router.get('/files', (req, res, next) => {
  try {
    requireLockerToken(tokenFrom(req), req.user.id);
    res.json({ files: listLockerFiles(req.user.id), locker: lockerInfo(req.user.id) });
  } catch (error) {
    next(error);
  }
});

router.post('/files', async (req, res, next) => {
  try {
    requireLockerToken(tokenFrom(req), req.user.id);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (!ids.length) throw badRequest('Select at least one file.', 'no_items');
    if (ids.length > 500) throw badRequest('You can lock up to 500 files at once.', 'too_many_items');
    const result = await moveFilesToLocker(req.user.id, ids);
    res.status(result.moved.length ? 201 : 200).json({
      moved: result.moved.length,
      skipped: result.skipped.length,
      files: result.moved,
      message: result.moved.length ? 'Moved to Locker.' : 'No files to save changes.',
    });
  } catch (error) {
    next(error);
  }
});

// "Update" on the Locker page: re-index encrypted files that are sitting in
// blobs/locker without a database row (restored backups, copied vault files).
router.post('/rescan', async (req, res, next) => {
  try {
    requireLockerToken(tokenFrom(req), req.user.id);
    const summary = await recoverLockerFiles(req.user.id);
    const recovered = summary.recovered.length;
    const refreshed = (summary.refreshed || []).length;
    const missing = summary.missing.length;
    let message = 'Locker is up to date.';
    if (recovered || refreshed) {
      const parts = [];
      if (recovered) parts.push(`Recovered ${recovered} locker file${recovered === 1 ? '' : 's'}`);
      if (refreshed) parts.push(`restored details for ${refreshed} locker entr${refreshed === 1 ? 'y' : 'ies'}`);
      message = `${parts.join(' and ')}.`;
    } else if (missing) {
      message = `${missing} locker entr${missing === 1 ? 'y is' : 'ies are'} missing the encrypted file.`;
    }
    res.json({
      folderId: summary.folderId,
      vaultDir: summary.vaultDir,
      scanned: summary.scanned,
      recovered: summary.recovered,
      refreshed: summary.refreshed || [],
      adopted: summary.adopted,
      missing: summary.missing,
      failed: summary.failed,
      locker: lockerInfo(req.user.id),
      message,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/restore', async (req, res, next) => {
  try {
    requireLockerToken(tokenFrom(req), req.user.id);
    const file = await restoreLockerFile(req.user.id, req.params.id, req.body?.folderId || null);
    const destination = file.folderName || 'My Files';
    res.json({ file, message: `Moved to ${destination}.` });
  } catch (error) {
    next(error);
  }
});

// Rename a protected file (recovered vault entries may only have a guessed name).
router.patch('/:id/rename', (req, res, next) => {
  try {
    requireLockerToken(tokenFrom(req), req.user.id);
    const name = String(req.body?.name || '').trim();
    if (!name) throw badRequest('Enter a name for this file.', 'invalid_name');
    const file = renameLockerFile(req.user.id, req.params.id, name);
    res.json({ file, message: `Renamed to “${file.name}”.` });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', (req, res, next) => {
  try {
    requireLockerToken(tokenFrom(req), req.user.id);
    const file = deleteLockerFile(req.user.id, req.params.id);
    res.json({ message: 'File deleted.', name: file.name });
  } catch (error) {
    next(error);
  }
});

router.patch('/pin', (req, res, next) => {
  try {
    requireAdmin(req);
    changeLockerPin(req.body?.currentPin, req.body?.newPin);
    res.json({ message: 'PIN updated.', locker: lockerInfo(req.user.id) });
  } catch (error) {
    next(error);
  }
});

export default router;
