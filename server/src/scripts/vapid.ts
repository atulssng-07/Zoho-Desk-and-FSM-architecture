/**
 * npm run vapid
 * Makes the key pair for phone notifications (Web Push). Copy the two lines into .env,
 * then restart the app. Make them once: new keys mean every phone must turn notifications on again.
 */
import webpush from 'web-push';

const keys = webpush.generateVAPIDKeys();
console.log('Add these lines to .env (keep the private key secret), then restart the app:\n');
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
