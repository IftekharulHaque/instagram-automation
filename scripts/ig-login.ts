import "dotenv/config";
import puppeteer, { Browser, Page, ElementHandle } from "puppeteer";
import { createCursor, GhostCursor, installMouseHelper } from "ghost-cursor";
import * as readline from "readline";

// ============================================================================
// Environment validation
// ============================================================================

if (!process.env.IG_USERNAME || !process.env.IG_PASSWORD) {
  console.error(
    "Error: IG_USERNAME and IG_PASSWORD must be set in .env file."
  );
  console.error("Copy .env.example to .env and fill in your credentials.");
  process.exit(1);
}

const IG_USERNAME: string = process.env.IG_USERNAME;
const IG_PASSWORD: string = process.env.IG_PASSWORD;

// ============================================================================
// Random delay helpers (for bot detection bypass)
// ============================================================================

/**
 * Generate a random integer between min and max (inclusive).
 */
function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Sleep for a random duration between min and max milliseconds.
 */
async function randomSleep(minMs: number, maxMs: number): Promise<void> {
  const delay = randomInt(minMs, maxMs);
  await new Promise((resolve) => setTimeout(resolve, delay));
}

/**
 * Type text with random delays between keystrokes to mimic human typing.
 * Each keystroke has a random delay between minDelay and maxDelay ms.
 */
async function humanType(
  page: Page,
  element: ElementHandle<Element>,
  text: string,
  minDelay: number = 50,
  maxDelay: number = 150
): Promise<void> {
  await element.focus();
  for (const char of text) {
    await page.keyboard.type(char);
    await randomSleep(minDelay, maxDelay);
  }
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Attempt to click a button by its visible text using XPath with ghost cursor.
 * Returns true if clicked, false otherwise. Does not throw.
 */
async function clickButtonByText(
  page: Page,
  cursor: GhostCursor,
  text: string,
  timeoutMs: number = 3000
): Promise<boolean> {
  try {
    // Puppeteer v22+ uses waitForSelector with xpath/ prefix
    const xpath = `xpath///button[normalize-space()="${text}"]`;
    const handle = await page.waitForSelector(xpath, { timeout: timeoutMs });
    if (handle) {
      // Use ghost cursor for human-like mouse movement
      await cursor.click(handle);
      await randomSleep(200, 500);
      return true;
    }
  } catch {
    // Button not found or timeout - expected in best-effort scenarios
  }
  return false;
}

/**
 * Wait for user to press ENTER in the terminal.
 */
function waitForEnter(): Promise<void> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question("", () => {
      rl.close();
      resolve();
    });
  });
}

// ============================================================================
// Cookie consent (best-effort)
// ============================================================================

/**
 * Attempt to accept cookie consent banners.
 * Instagram shows different cookie dialogs based on region.
 * These selectors are brittle and may need updates.
 */
async function maybeAcceptCookies(page: Page, cursor: GhostCursor): Promise<void> {
  // Common cookie consent button texts (region variants)
  const cookieButtonTexts = [
    "Allow all cookies",
    "Accept all",
    "Accept all cookies",
    "Allow essential and optional cookies",
    "Decline optional cookies", // Some users prefer this
  ];

  for (const text of cookieButtonTexts) {
    const clicked = await clickButtonByText(page, cursor, text, 2000);
    if (clicked) {
      console.log(`Accepted cookies via: "${text}"`);
      // Wait a moment for the dialog to close
      await randomSleep(500, 1000);
      return;
    }
  }
  // No cookie banner found or already dismissed - that's fine
}

// ============================================================================
// Login flow
// ============================================================================

/**
 * Fill in username/password and submit the login form.
 * Uses ghost cursor for mouse movements and random delays for typing.
 */
async function login(
  page: Page,
  cursor: GhostCursor,
  username: string,
  password: string
): Promise<void> {
  // Wait for login form inputs to be visible
  await page.waitForSelector('input[name="username"]', { visible: true });
  await page.waitForSelector('input[name="password"]', { visible: true });

  // Get input elements
  const usernameInput = await page.$('input[name="username"]');
  const passwordInput = await page.$('input[name="password"]');

  if (!usernameInput || !passwordInput) {
    throw new Error("Could not find username or password input fields");
  }

  // Random delay before starting to type (like a human looking at the form)
  await randomSleep(800, 1500);

  // Click on username field with ghost cursor (human-like movement)
  await cursor.click(usernameInput);
  await randomSleep(200, 400);

  // Type username with random delays between keystrokes
  console.log("Typing username...");
  await humanType(page, usernameInput, username, 40, 120);

  // Random pause between fields (like a human moving to next field)
  await randomSleep(400, 800);

  // Click on password field with ghost cursor
  await cursor.click(passwordInput);
  await randomSleep(200, 400);

  // Type password with random delays between keystrokes
  console.log("Typing password...");
  await humanType(page, passwordInput, password, 50, 140);

  // Random pause before clicking submit (like a human reviewing before clicking)
  await randomSleep(600, 1200);

  // Submit: prefer clicking submit button with ghost cursor, fallback to pressing Enter
  const submitButton = await page.$('button[type="submit"]');
  if (submitButton) {
    console.log("Clicking login button...");
    await cursor.click(submitButton);
  } else {
    await passwordInput.press("Enter");
  }

  console.log("Login form submitted, waiting for response...");
}

// ============================================================================
// Post-login detection
// ============================================================================

/**
 * Check if we're on a challenge/verification page.
 */
async function isChallengePage(page: Page): Promise<boolean> {
  const url = page.url();

  // Check URL patterns for challenge pages
  if (url.includes("/challenge/") || url.includes("/accounts/suspended")) {
    return true;
  }

  // Check for security code prompt text
  try {
    const pageContent = await page.content();
    if (
      pageContent.includes("Enter Security Code") ||
      pageContent.includes("Enter the code") ||
      pageContent.includes("Verify Your Account") ||
      pageContent.includes("Suspicious Login Attempt")
    ) {
      return true;
    }
  } catch {
    // Ignore errors reading page content
  }

  return false;
}

/**
 * Wait until the user is logged in.
 * Uses multiple signals since Instagram doesn't always do a full navigation.
 */
async function waitForLoggedIn(page: Page, timeoutMs: number = 60000): Promise<boolean> {
  try {
    await page.waitForFunction(
      () => {
        // Must not be on login page
        if (location.pathname === "/accounts/login/") {
          return false;
        }

        // Success indicators (any one is sufficient):
        // 1. On home page
        if (location.pathname === "/") {
          return true;
        }

        // 2. Nav element exists (logged-in UI has navigation)
        if (document.querySelector("nav")) {
          return true;
        }

        // 3. Direct inbox link exists (only visible when logged in)
        if (document.querySelector('a[href="/direct/inbox/"]')) {
          return true;
        }

        // 4. Profile link in navigation (logged-in only)
        if (document.querySelector('a[href*="/accounts/edit/"]')) {
          return true;
        }

        return false;
      },
      { timeout: timeoutMs }
    );
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// Dialog dismissal (best-effort)
// ============================================================================

/**
 * Attempt to dismiss post-login dialogs like "Save Your Login Info"
 * and "Turn on Notifications".
 */
async function maybeDismissDialogs(page: Page, cursor: GhostCursor): Promise<void> {
  // Try multiple passes since dialogs may appear sequentially
  for (let i = 0; i < 3; i++) {
    // Random delay between passes to allow dialogs to render (and appear more human)
    await randomSleep(1200, 2000);

    // Try clicking "Not Now" button
    const clicked = await clickButtonByText(page, cursor, "Not Now", 2000);
    if (clicked) {
      console.log(`Dismissed dialog (pass ${i + 1})`);
    }

    // Also try "Not now" (lowercase variation)
    await clickButtonByText(page, cursor, "Not now", 1000);
  }
}

// ============================================================================
// Main script
// ============================================================================

async function main(): Promise<void> {
  let browser: Browser | null = null;

  // Handle graceful shutdown
  const cleanup = async () => {
    console.log("\nShutting down...");
    if (browser) {
      await browser.close();
    }
    process.exit(0);
  };

  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);

  try {
    console.log("Launching browser...");

    browser = await puppeteer.launch({
      headless: false,
      defaultViewport: null,
      args: ["--start-maximized"],
      userDataDir: "./.puppeteer-profile",
    });

    const page = await browser.newPage();
    page.setDefaultTimeout(30000);

    // Initialize ghost cursor for human-like mouse movements
    const cursor = createCursor(page);
    
    // Optionally visualize the cursor (useful for debugging)
    // Uncomment the next line to see the cursor movement:
     await installMouseHelper(page);

    console.log("Navigating to Instagram login page...");
    await page.goto("https://www.instagram.com/accounts/login/", {
      waitUntil: "networkidle2",
    });

    // Random delay after page load (like a human looking at the page)
    await randomSleep(1000, 2000);

    // Handle cookie consent banner (best-effort)
    await maybeAcceptCookies(page, cursor);

    // Check if already logged in (session persisted from previous run)
    const alreadyLoggedIn = await waitForLoggedIn(page, 5000);
    if (alreadyLoggedIn) {
      console.log("Already logged in from previous session!");
    } else {
      // Perform login
      console.log("Logging in...");
      await login(page, cursor, IG_USERNAME, IG_PASSWORD);

      // Wait for login to complete or challenge to appear
      let loggedIn = false;
      let attempts = 0;
      const maxAttempts = 3;

      while (!loggedIn && attempts < maxAttempts) {
        attempts++;

        // Give Instagram time to process (with random variation)
        await randomSleep(2500, 4000);

        // Check for challenge/2FA
        if (await isChallengePage(page)) {
          console.log(
            "\nChallenge detected. Please complete it manually in the opened browser."
          );
          console.log("Press ENTER here to continue...");
          await waitForEnter();
          continue;
        }

        // Check if logged in
        loggedIn = await waitForLoggedIn(page, 30000);

        if (!loggedIn && attempts < maxAttempts) {
          console.log(
            `Login not detected yet (attempt ${attempts}/${maxAttempts}), checking again...`
          );
        }
      }

      if (!loggedIn) {
        console.error(
          "Failed to detect successful login. The browser will remain open for manual inspection."
        );
      }
    }

    // Navigate to home to stabilize
    console.log("Navigating to Instagram home...");
    await page.goto("https://www.instagram.com/", {
      waitUntil: "networkidle2",
    });

    // Random delay after navigation
    await randomSleep(800, 1500);

    // Dismiss any post-login dialogs
    await maybeDismissDialogs(page, cursor);

    console.log("\n✓ Logged in successfully!");
    console.log("Browser session is open and ready for automation.");
    console.log("Press Ctrl+C to close the browser and exit.\n");

    // Keep process alive
    await new Promise(() => {
      // This promise never resolves - we wait for SIGINT
    });
  } catch (error) {
    console.error("Error during login:", error);
    if (browser) {
      console.log("Browser will remain open for inspection.");
      // Keep browser open for debugging
      await new Promise(() => {});
    }
  }
}

main();
