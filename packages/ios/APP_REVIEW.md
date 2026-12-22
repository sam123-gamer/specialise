# App Store review

## App Review notes (paste into App Store Connect)

SPECIALISE for iPhone is a companion to SPECIALISE, software that runs on the user's own Mac and runs
coding agents there. The phone shows what those agents are doing and how busy the Mac is, and lets the
user allow or refuse an agent's request (for example to change a file or run a command).

Real use needs SPECIALISE running on a Mac on the same local network as the iPhone. You do not need a
Mac to review the app:

1. Open the app.
2. On the first screen, scroll to the bottom and tap "Try the demo". No network, pairing, account or
   sign-in is needed.
3. Every screen of the live view works with sample data: the Mac's readings update every 2 seconds,
   agent tasks progress and finish, and a request for approval appears within a few seconds and then
   about every 25 seconds. Tap "See everything" to read it in full, then "Allow once" or "Don't allow".
4. To leave, tap the ••• button and choose "Exit demo".

The demo does not show pairing or sign-in, which need a real Mac.

Pairing: on the Mac, the user chooses Account > Your phone > Pair a phone, then scans the QR code with
the iPhone's Camera (or pastes the link shown under it). The app confirms with the user, then connects
directly to that Mac over the local network, accepting only that Mac's certificate. The app asks for
Local Network access for this.

Accounts: the app does not create accounts. After pairing, the user signs in with the account they made
in SPECIALISE on their Mac.

Data: the app talks only to the user's own Mac, over the local network. It has no analytics,
advertising or third-party SDKs.

## App Privacy questionnaire

- Data collection: "Data Not Collected". The developer receives nothing from the iPhone app. What the
  user types (email, password, code) and the phone's name go only to the user's own Mac.
- Tracking: none. No tracking domains, no advertising identifier.
- On the phone: the connection details, sign-in session and trusted-device token are kept in the iOS
  keychain, on this device only. Demo mode stores nothing.
- Matches `Specialise/PrivacyInfo.xcprivacy`: no tracking, no collected data types.

### Check before submitting

This is for the developer, not for App Store Connect. SPECIALISE on the Mac, when it has no email key
of its own, sends sign-in code emails through the developer's relay
(`specialise.sammit-b13.workers.dev/api/mail`), so the address passes through a developer-run service,
including when the sign-in was started on the phone. If the relay or its email provider keeps addresses
or logs longer than needed to send the message, declare "Email Address" (App Functionality, linked to
the user, not used for tracking) instead of "Data Not Collected".
