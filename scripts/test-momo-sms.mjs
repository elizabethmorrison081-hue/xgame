// Checks the MoMo SMS reader (src/lib/momo-sms.ts): run with `npm run test:sms`.
import assert from 'node:assert/strict';
import { parseMomoSms } from '../src/lib/momo-sms.ts';

let passed = 0;
const check = (name, sender, text, expected) => {
  const got = parseMomoSms(sender, text);
  for (const [key, value] of Object.entries(expected)) {
    assert.deepEqual(got[key], value, `${name}: ${key} was ${JSON.stringify(got[key])}`);
  }
  passed++;
  console.log('  ✓', name);
};

check(
  'Telecel, same network (reference typed by the payer)',
  'T-CASH',
  '0000011841337627 Confirmed. You have received GHS30.20 from 233201112233 - AKUA DONKOR on 2026-01-23 at 20:16:20. Your Telecel Cash balance is GHS154.30. Reference: KX472.',
  { incoming: true, network: 'telecel', amount: 30.2, transactionId: '0000011841337627', senderName: 'AKUA DONKOR',
    senderPhone: '0201112233', reference: 'KX472', crossNetwork: false },
);

check(
  'Telecel, from MTN (cross-network; the trailing Ref is Telecel’s own)',
  'T-CASH',
  '0000011980473267 Confirmed. You have received GHS50.00 from MTN MOBILE MONEY with transaction reference: Transfer From: 233531112244-KWAKU MENSAH BOAKYE on 2026-02-05 at 21:28:33. Your Telecel Cash balance is GHS1,007.89. Ref: 1',
  { incoming: true, network: 'telecel', amount: 50, transactionId: '0000011980473267',
    senderName: 'KWAKU MENSAH BOAKYE', senderPhone: '0531112244', reference: null, crossNetwork: true },
);

check(
  'Telecel, from AirtelTigo',
  'TelecelCash',
  '0000011980473268 Confirmed. You have received GHS70.00 from AIRTEL-TIGO with transaction reference: Transfer From: 233271234567-ANDY OKAI on 2026-02-05 at 21:28:33. Your Telecel Cash balance is GHS1,077.89. Ref: 1',
  { amount: 70, senderName: 'ANDY OKAI', senderPhone: '0271234567', crossNetwork: true },
);

check(
  'MTN MoMo payment received',
  'MobileMoney',
  'Payment received for GHS 1,250.00 from KWAME MENSAH Current Balance: GHS 3,050.00 . Available Balance: GHS 3,050.00. Reference: KX472. Transaction ID: 41234567890. TRANSACTION FEE: 0.00',
  { incoming: true, network: 'mtn', amount: 1250, transactionId: '41234567890', senderName: 'KWAME MENSAH',
    reference: 'KX472', crossNetwork: false },
);

check(
  'MTN with the sender number before the name',
  'MTN MoMo',
  'Payment received for GHS 20.00 from 0244123456 ABENA BOATENG Current Balance: GHS 70.00 . Available Balance: GHS 70.00. Reference: pay. Financial Transaction Id: 41234567899.',
  { amount: 20, senderName: 'ABENA BOATENG', senderPhone: '0244123456', transactionId: '41234567899', reference: 'pay' },
);

check(
  'AT Money received',
  'AT Money',
  'You have received GHS 50.00 from KOFI ASANTE (0271234567). Ref: KX472. Trans ID: AT2611030001. Your new AT Money balance is GHS 80.00.',
  { incoming: true, network: 'at', amount: 50, transactionId: 'AT2611030001', senderName: 'KOFI ASANTE',
    senderPhone: '0271234567', reference: 'KX472', crossNetwork: false },
);

check(
  'payments the phone made are not incoming',
  'MobileMoney',
  'Payment made for GHS 30.00 to ECG PREPAID. Current Balance: GHS 20.00. Transaction ID: 41234567000.',
  { incoming: false, amount: 30 },
);

check(
  'money sent from the phone is not incoming',
  'T-CASH',
  '0000011841337699 Confirmed. You have sent GHS10.00 to 233201111111 - AMA OWUSU on 2026-01-23. Your Telecel Cash balance is GHS144.30.',
  { incoming: false, amount: 10 },
);

check('a message without money', 'MTN', 'Your MTN data bundle expires tomorrow.', { incoming: false, amount: null });

check(
  'airtime received is not money (it could otherwise pass for a payment)',
  'MTN',
  'You have received GHS 50.00 airtime from 233244123456. Your new airtime balance is GHS 52.10.',
  { incoming: false, amount: 50, transactionId: null },
);

check(
  'a data bundle received is not money either',
  'AT',
  'You have received a 5GB Data bundle worth GHS 20.00 from 0271234567.',
  { incoming: false },
);

console.log(`\nAll ${passed} SMS checks passed.`);
