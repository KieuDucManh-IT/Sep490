import express from 'express';
import {
  optionalAuth,
  getWardrobe,
  createWardrobeItem,
  deleteWardrobeItem,
} from '../controllers/wardrobeController.js';

const router = express.Router();

router.get('/', optionalAuth, getWardrobe);
router.post('/', optionalAuth, createWardrobeItem);
router.delete('/:id', optionalAuth, deleteWardrobeItem);

export default router;
