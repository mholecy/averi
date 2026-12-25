package dev.averi.reader;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.Build;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Xml;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.io.StringWriter;
import java.lang.reflect.InvocationTargetException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;
import org.xmlpull.v1.XmlSerializer;

/**
 * The reader of Android's trees (docs/adr/0050-a-reader-on-the-device-answers-androids-trees.md): a process that holds
 * UiAutomation and answers tree reads over stdin and stdout. Tree reads only: no input, no screenshots. Run by
 * app_process as the shell user (src/adapters/android-reader-protocol.ts talks to it; its one argument is the idle time
 * in ms after which UiAutomation is let go). Shipped as the jar in src/adapters/android-reader-jar.ts, which
 * "npm run build:android-reader" makes from this file: change this file, then run it.
 *
 * A request is one line, "id op [quiet since max]"; an answer is a line "averi id ok|error key=value... bytes=n", then
 * n bytes and a line feed. Ops: connect, read, release, ping. A read's quiet is how long the screen must have raised no
 * accessibility event (0: answer at once), since the ms since the host's last action ended (-1: none), max the longest
 * wait for that quiet, counted from the request's arrival. The end of stdin ends the process, a read under way or not.
 *
 * The XML is the one "uiautomator dump" prints: AOSP's AccessibilityNodeInfoDumper, its attributes, order and filter.
 */
public final class AveriReader {
    /** A failure with the word the host tells it by. */
    private static final class Failure extends Exception {
        final String kind;

        Failure(String kind, String message) {
            super(message);
            this.kind = kind;
        }
    }

    /**
     * How long after its arrival a read with no window to read is given up, and how often it looks meanwhile: as long as
     * a dump took to say so, since the host's own retries (a second look, a capture's five) are counted in such reads.
     */
    private static final long NULL_ROOT_MS = 2000;
    private static final long NULL_ROOT_AGAIN_MS = 100;

    private final BlockingQueue<String> requests = new LinkedBlockingQueue<>();
    private final PrintStream out = new PrintStream(System.out, false);
    private final HandlerThread events = new HandlerThread("averi-events");
    private final AtomicLong lastEvent = new AtomicLong();
    private final AtomicLong eventCount = new AtomicLong();
    private final long idleMs;
    private volatile UiAutomation held;
    /** How many times UiAutomation was taken: a host tells by it whether two reads came by one connection. */
    private int connections;

    private AveriReader(long idleMs) {
        this.idleMs = idleMs;
    }

    public static void main(String[] args) throws Exception {
        // AccessibilityInteractionClient expects a main looper, as AOSP's UiAutomationShellWrapper says.
        Looper.prepareMainLooper();
        new AveriReader(args.length > 0 ? Long.parseLong(args[0]) : 5000).serve();
    }

    private void serve() throws Exception {
        events.start();
        Thread input = new Thread(this::readRequests, "averi-stdin");
        input.setDaemon(true);
        input.start();
        answer("hello", "ok", "pid=" + android.os.Process.myPid() + " sdk=" + Build.VERSION.SDK_INT, "");
        while (true) {
            String line = held == null ? requests.take() : requests.poll(idleMs, TimeUnit.MILLISECONDS);
            if (line == null) release();
            else handle(line.trim().split(" +"));
        }
    }

    /** The host's lines, and its end: the process goes at once, whatever the main thread is waiting for. */
    private void readRequests() {
        try {
            BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
            for (String line = in.readLine(); line != null; line = in.readLine()) if (!line.trim().isEmpty()) requests.add(line);
        } catch (IOException gone) {
            // The host's end, as the end of its stream is.
        }
        // Let go politely if that is quick; the death of the process lets go too (UiAutomationManager links to it).
        Thread polite = new Thread(this::release);
        polite.setDaemon(true);
        polite.start();
        try {
            polite.join(300);
        } catch (InterruptedException e) {
            // Going anyway.
        }
        Runtime.getRuntime().halt(0);
    }

    private void handle(String[] r) {
        String id = r[0];
        String op = r.length > 1 ? r[1] : "";
        try {
            long at = SystemClock.uptimeMillis();
            if (op.equals("read")) read(id, at, Long.parseLong(r[2]), Long.parseLong(r[3]), Long.parseLong(r[4]));
            else if (op.equals("connect")) answer(id, "ok", "connect=" + connect() + " connection=" + connections, "");
            else if (op.equals("release")) {
                release();
                answer(id, "ok", "", "");
            } else if (op.equals("ping")) answer(id, "ok", "held=" + (held != null), "");
            else throw new Failure("bad-request", "no op " + op);
        } catch (Failure f) {
            answer(id, "error", "kind=" + f.kind, String.valueOf(f.getMessage()));
        } catch (Exception e) {
            answer(id, "error", "kind=failed", e.toString());
        }
    }

    private void answer(String id, String word, String facts, String body) {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        byte[] head = ("averi " + id + " " + word + (facts.isEmpty() ? "" : " " + facts) + " bytes=" + bytes.length + "\n").getBytes(StandardCharsets.UTF_8);
        out.write(head, 0, head.length);
        out.write(bytes, 0, bytes.length);
        out.write('\n');
        out.flush();
    }

    /** Takes UiAutomation, other accessibility services left running; how long it took, 0 when it is held already. */
    private long connect() throws Exception {
        if (held != null) return 0;
        long from = SystemClock.uptimeMillis();
        Object connection = Class.forName("android.app.UiAutomationConnection").getConstructor().newInstance();
        UiAutomation ua = UiAutomation.class.getDeclaredConstructor(Looper.class, Class.forName("android.app.IUiAutomationConnection")).newInstance(events.getLooper(), connection);
        try {
            UiAutomation.class.getMethod("connect", int.class).invoke(ua, UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
        } catch (InvocationTargetException e) {
            for (Throwable t = e; t != null; t = t.getCause()) {
                if (String.valueOf(t.getMessage()).contains("already registered")) throw new Failure("busy", "another process holds UiAutomation: " + t.getMessage());
                if (t instanceof TimeoutException) {
                    // Registered, and never told so: left there, the next connect would meet it as another holder.
                    disconnect(ua);
                    throw new Failure("connect-timeout", String.valueOf(t.getMessage()));
                }
            }
            throw e;
        }
        held = ua;
        connections++;
        lastEvent.set(SystemClock.uptimeMillis());
        ua.setOnAccessibilityEventListener(event -> {
            lastEvent.set(SystemClock.uptimeMillis());
            eventCount.incrementAndGet();
        });
        AccessibilityServiceInfo info = ua.getServiceInfo();
        info.flags |= AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;
        ua.setServiceInfo(info);
        return SystemClock.uptimeMillis() - from;
    }

    private synchronized void release() {
        UiAutomation ua = held;
        held = null;
        if (ua != null) disconnect(ua);
    }

    private static void disconnect(UiAutomation ua) {
        try {
            UiAutomation.class.getMethod("disconnect").invoke(ua);
        } catch (ReflectiveOperationException e) {
            System.err.println("averi reader: not let go: " + e.getCause());
        }
    }

    private void read(String id, long at, long quietMs, long sinceMs, long maxMs) throws Exception {
        long connect = connect();
        UiAutomation ua = held;
        long from = SystemClock.uptimeMillis();
        // The action's age was told before the line travelled: counted from its arrival it is never too old.
        long acted = sinceMs < 0 ? 0 : at - sinceMs;
        long walk;
        long before;
        AccessibilityNodeInfo root;
        while (true) {
            awaitQuiet(quietMs, acted, at, maxMs);
            walk = SystemClock.uptimeMillis();
            before = eventCount.get();
            clearCache(ua);
            root = ua.getRootInActiveWindow();
            if (root != null) break;
            if (walk - at >= NULL_ROOT_MS) throw new Failure("null-root", "null root node");
            Thread.sleep(NULL_ROOT_AGAIN_MS);
        }
        String xml = dump(root);
        long done = SystemClock.uptimeMillis();
        answer(id, "ok", "connect=" + connect + " connection=" + connections + " quiet=" + (walk - from) + " walk=" + (done - walk) + " during=" + (eventCount.get() - before) + " events=" + before, xml);
    }

    /** Returns quietMs after the later of the last event and the host's last action; fails maxMs after the request came. */
    private void awaitQuiet(long quietMs, long acted, long at, long maxMs) throws Exception {
        while (quietMs > 0) {
            long now = SystemClock.uptimeMillis();
            long left = Math.max(lastEvent.get(), acted) + quietMs - now;
            if (left <= 0) return;
            if (now - at >= maxMs) throw new Failure("not-quiet", "no " + quietMs + " ms without an accessibility event in " + maxMs + " ms");
            Thread.sleep(Math.min(left, maxMs - (now - at)));
        }
    }

    /** UiAutomation#clearCache is there from API 34; before it, the client's own by the connection's id. */
    private static void clearCache(UiAutomation ua) throws Exception {
        if (Build.VERSION.SDK_INT >= 34) {
            if (!Boolean.TRUE.equals(UiAutomation.class.getMethod("clearCache").invoke(ua))) throw new Failure("cache", "the node cache was not cleared");
            return;
        }
        Class<?> client = Class.forName("android.view.accessibility.AccessibilityInteractionClient");
        Object connection = UiAutomation.class.getMethod("getConnectionId").invoke(ua);
        client.getMethod("clearCache", int.class).invoke(client.getMethod("getInstance").invoke(null), connection);
    }

    // --- AOSP's AccessibilityNodeInfoDumper, as "uiautomator dump" calls it ---

    private static String dump(AccessibilityNodeInfo root) throws Exception {
        Class<?> global = Class.forName("android.hardware.display.DisplayManagerGlobal");
        Display display = (Display) global.getMethod("getRealDisplay", int.class).invoke(global.getMethod("getInstance").invoke(null), Display.DEFAULT_DISPLAY);
        Point size = new Point();
        display.getRealSize(size);
        StringWriter text = new StringWriter();
        XmlSerializer xml = Xml.newSerializer();
        xml.setOutput(text);
        xml.startDocument("UTF-8", true);
        xml.startTag("", "hierarchy");
        xml.attribute("", "rotation", Integer.toString(display.getRotation()));
        node(root, xml, 0, new Rect(0, 0, size.x, size.y));
        xml.endTag("", "hierarchy");
        xml.endDocument();
        return text.toString();
    }

    private static void node(AccessibilityNodeInfo n, XmlSerializer xml, int index, Rect screen) throws IOException {
        xml.startTag("", "node");
        if (unfriendly(n)) xml.attribute("", "NAF", "true");
        xml.attribute("", "index", Integer.toString(index));
        xml.attribute("", "text", safe(n.getText()));
        xml.attribute("", "resource-id", safe(n.getViewIdResourceName()));
        xml.attribute("", "class", safe(n.getClassName()));
        xml.attribute("", "package", safe(n.getPackageName()));
        xml.attribute("", "content-desc", safe(n.getContentDescription()));
        xml.attribute("", "checkable", Boolean.toString(n.isCheckable()));
        xml.attribute("", "checked", Boolean.toString(n.isChecked()));
        xml.attribute("", "clickable", Boolean.toString(n.isClickable()));
        xml.attribute("", "enabled", Boolean.toString(n.isEnabled()));
        xml.attribute("", "focusable", Boolean.toString(n.isFocusable()));
        xml.attribute("", "focused", Boolean.toString(n.isFocused()));
        xml.attribute("", "scrollable", Boolean.toString(n.isScrollable()));
        xml.attribute("", "long-clickable", Boolean.toString(n.isLongClickable()));
        xml.attribute("", "password", Boolean.toString(n.isPassword()));
        xml.attribute("", "selected", Boolean.toString(n.isSelected()));
        Rect bounds = new Rect();
        n.getBoundsInScreen(bounds);
        xml.attribute("", "bounds", (bounds.intersect(screen) ? bounds : new Rect()).toShortString());
        // Android 16's dumper writes these two and Android 15's does not (AOSP's release tags).
        if (Build.VERSION.SDK_INT >= 36) {
            xml.attribute("", "drawing-order", Integer.toString(n.getDrawingOrder()));
            xml.attribute("", "hint", safe(n.getHintText()));
        }
        int count = n.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = n.getChild(i);
            if (child == null || !child.isVisibleToUser()) continue;
            node(child, xml, i, screen);
            child.recycle();
        }
        xml.endTag("", "node");
    }

    /** The dumper's NAF: an enabled control that takes a click, with no text or description on it or beneath it. */
    private static boolean unfriendly(AccessibilityNodeInfo n) {
        String name = safe(n.getClassName());
        for (String c : new String[] {"GridView", "GridLayout", "ListView", "TableLayout"}) if (name.endsWith("android.widget." + c)) return false;
        return n.isClickable() && n.isEnabled() && !named(n) && !namedBeneath(n);
    }

    private static boolean named(AccessibilityNodeInfo n) {
        return !safe(n.getContentDescription()).isEmpty() || !safe(n.getText()).isEmpty();
    }

    private static boolean namedBeneath(AccessibilityNodeInfo n) {
        int count = n.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = n.getChild(i);
            if (child != null && (named(child) || namedBeneath(child))) return true;
        }
        return false;
    }

    /** What the dumper writes a dot for: the characters XML 1.1 discourages, those a char can be. */
    private static String safe(CharSequence cs) {
        if (cs == null) return "";
        StringBuilder kept = new StringBuilder(cs.length());
        for (int i = 0; i < cs.length(); i++) {
            char ch = cs.charAt(i);
            boolean bad = (ch >= 0x1 && ch <= 0x8) || (ch >= 0xB && ch <= 0xC) || (ch >= 0xE && ch <= 0x1F) || (ch >= 0x7F && ch <= 0x84) || (ch >= 0x86 && ch <= 0x9F) || (ch >= 0xFDD0 && ch <= 0xFDDF);
            kept.append(bad ? '.' : ch);
        }
        return kept.toString();
    }
}
