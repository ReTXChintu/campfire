import 'dart:async';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'ctr.dart';

/// Hands a downloaded video to Campfire's player without ever writing it out decrypted: a small web
/// server on this device's loopback address only, answering one secret address per video being
/// played, that reads the encrypted file and decrypts just the bytes asked for (Range requests, so
/// the player can seek). Nothing outside this app can reach it from another device, and an address
/// is forgotten as soon as its player closes.
class OfflineServer {
  OfflineServer._();

  static HttpServer? _server;
  static final Map<String, ({File file, CtrCipher cipher})> _open = {};
  static const _chunk = 256 * 1024;

  /// The address the player opens for [file], decrypted with [cipher].
  static Future<Uri> serve(File file, CtrCipher cipher) async {
    final server = _server ??= await _start();
    final random = Random.secure();
    final token = List.generate(24, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
    _open[token] = (file: file, cipher: cipher);
    return Uri.parse('http://127.0.0.1:${server.port}/$token');
  }

  /// Forgets an address once its player has closed.
  static void release(Uri uri) {
    _open.remove(uri.pathSegments.firstOrNull);
  }

  static Future<HttpServer> _start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((req) => unawaited(_handle(req)));
    return server;
  }

  static Future<void> _handle(HttpRequest req) async {
    final res = req.response;
    final entry = _open[req.uri.pathSegments.firstOrNull];
    if (entry == null || (req.method != 'GET' && req.method != 'HEAD')) {
      res.statusCode = HttpStatus.notFound;
      await res.close();
      return;
    }
    RandomAccessFile? raf;
    try {
      final size = await entry.file.length();
      var start = 0;
      var end = size - 1;
      final range = RegExp(r'^bytes=(\d*)-(\d*)$').firstMatch(req.headers.value(HttpHeaders.rangeHeader) ?? '');
      if (range != null) {
        final a = range.group(1)!, b = range.group(2)!;
        if (a.isEmpty && b.isNotEmpty) {
          start = max(0, size - int.parse(b));
        } else {
          start = int.tryParse(a) ?? 0;
          if (b.isNotEmpty) end = min(size - 1, int.parse(b));
        }
        if (start >= size || start > end) {
          res.statusCode = HttpStatus.requestedRangeNotSatisfiable;
          res.headers.set(HttpHeaders.contentRangeHeader, 'bytes */$size');
          await res.close();
          return;
        }
        res.statusCode = HttpStatus.partialContent;
        res.headers.set(HttpHeaders.contentRangeHeader, 'bytes $start-$end/$size');
      }
      res.headers
        ..set(HttpHeaders.acceptRangesHeader, 'bytes')
        ..contentType = ContentType.binary
        ..contentLength = end - start + 1;
      if (req.method == 'HEAD') {
        await res.close();
        return;
      }
      raf = await entry.file.open();
      await raf.setPosition(start);
      var at = start;
      while (at <= end) {
        final want = min(_chunk, end - at + 1);
        final data = Uint8List(want);
        final read = await raf.readInto(data);
        if (read <= 0) break;
        final bytes = read == want ? data : Uint8List.sublistView(data, 0, read);
        entry.cipher.apply(bytes, at);
        res.add(bytes);
        await res.flush();
        at += read;
      }
      await res.close();
    } catch (_) {
      // The player closed the connection (a seek, or it was left): nothing to tell anyone.
      try {
        await res.close();
      } catch (_) {}
    } finally {
      await raf?.close();
    }
  }
}
