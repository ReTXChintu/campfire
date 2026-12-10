import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:campfire_mobile/services/downloads/ctr.dart';
import 'package:campfire_mobile/services/downloads/download_store.dart';
import 'package:campfire_mobile/services/downloads/offline_server.dart';
import 'package:flutter_test/flutter_test.dart';

Uint8List hex(String s) => Uint8List.fromList([for (var i = 0; i < s.length; i += 2) int.parse(s.substring(i, i + 2), radix: 16)]);
String toHex(List<int> b) => b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();

/// Downloads for watching offline: the decryption must agree with the server's encryption (backend
/// lib/downloads.ts's `cipherAt`, checked against the same vectors in scripts/smoke-downloads.mjs),
/// from any byte; the player's feed must hand back the right bytes for any range; and a licence
/// decides what plays.
void main() {
  // NIST SP 800-38A F.5.5, CTR-AES256.
  final key = hex('603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4');
  final iv = hex('f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff');
  final plain = hex('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51'
      '30c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710');
  const expected = '601ec313775789a5b7a7f504bbf3d228f443e3ca4d62b59aca84e990cacaf5c5'
      '2b0930daa23de94ce87017ba2d84988ddfc9c58db67aada613c2dd08457941a6';

  group('the decryption', () {
    test("matches NIST's vectors, the counter carrying over a byte", () {
      final data = Uint8List.fromList(plain);
      CtrCipher(key, iv).apply(data, 0);
      expect(toHex(data), expected);
    });

    test('starts at any byte', () {
      for (final offset in [1, 15, 16, 21, 47, 63]) {
        final data = Uint8List.fromList(plain.sublist(offset));
        CtrCipher(key, iv).apply(data, offset);
        expect(toHex(data), expected.substring(offset * 2), reason: 'from byte $offset');
      }
    });

    test('wraps at 2^128', () {
      final a = Uint8List(16);
      CtrCipher(key, Uint8List(16)..fillRange(0, 16, 0xff)).apply(a, 16);
      final b = Uint8List(16);
      CtrCipher(key, Uint8List(16)).apply(b, 0);
      expect(a, b);
    });

    test('undoes itself, chunk by chunk', () {
      final random = Random(7);
      final original = Uint8List.fromList(List.generate(100003, (_) => random.nextInt(256)));
      final data = Uint8List.fromList(original);
      final cipher = CtrCipher(key, iv);
      cipher.apply(data, 0);
      expect(data, isNot(original));
      for (var at = 0; at < data.length; at += 4099) {
        final end = min(data.length, at + 4099);
        final part = Uint8List.sublistView(data, at, end);
        cipher.apply(part, at);
      }
      expect(data, original);
    });
  });

  test("the player's feed sends the right bytes for any range, and nothing to a wrong address", () async {
    final random = Random(3);
    final original = Uint8List.fromList(List.generate(700001, (_) => random.nextInt(256)));
    final encrypted = Uint8List.fromList(original);
    CtrCipher(key, iv).apply(encrypted, 0);
    final dir = await Directory.systemTemp.createTemp('campfire-offline-');
    addTearDown(() => dir.delete(recursive: true));
    final file = File('${dir.path}/x.cfv')..writeAsBytesSync(encrypted);
    expect(file.readAsBytesSync(), isNot(original), reason: 'kept encrypted on disk');

    final url = await OfflineServer.serve(file, CtrCipher(key, iv));
    expect(url.host, '127.0.0.1');
    final client = HttpClient();
    addTearDown(() => client.close(force: true));
    Future<(int, List<int>, String?)> get(Uri uri, [String? range]) async {
      final req = await client.getUrl(uri);
      if (range != null) req.headers.set('Range', range);
      final res = await req.close();
      final body = await res.fold<List<int>>(<int>[], (all, chunk) => all..addAll(chunk));
      return (res.statusCode, body, res.headers.value('content-range'));
    }

    final (status, whole, _) = await get(url);
    expect(status, 200);
    expect(whole, original);
    final (partStatus, part, range) = await get(url, 'bytes=300017-400000');
    expect(partStatus, 206);
    expect(range, 'bytes 300017-400000/700001');
    expect(part, original.sublist(300017, 400001));
    final (_, tail, _) = await get(url, 'bytes=-5');
    expect(tail, original.sublist(700001 - 5));
    expect((await get(url, 'bytes=800000-')).$1, 416);

    expect((await get(url.replace(path: '/not-it'))).$1, 404);
    OfflineServer.release(url);
    expect((await get(url)).$1, 404, reason: 'forgotten once its player closes');
  });

  group('a licence', () {
    DownloadItem item({required DateTime licensedUntil, DateTime? renewedAt, DownloadState state = DownloadState.done}) => DownloadItem(
          id: 'd1',
          fileId: 'f1',
          quality: 'original',
          qualityLabel: 'Original',
          title: 'Eetha',
          video: const {'fileId': 'f1'},
          state: state,
          licensedUntil: licensedUntil,
          renewedAt: renewedAt ?? DateTime(2026, 12, 1),
          createdAt: DateTime(2026, 12, 1),
        );
    final store = DownloadStore();
    final now = DateTime(2026, 12, 10);

    test('plays while it runs', () {
      expect(store.whyNotPlayable(item(licensedUntil: DateTime(2026, 12, 31)), now: now), isNull);
    });
    test('not once it has run out', () {
      expect(store.whyNotPlayable(item(licensedUntil: DateTime(2026, 12, 9)), now: now), contains('licence has run out'));
    });
    test("not with the device's clock put back past the last renewal", () {
      expect(
        store.whyNotPlayable(item(licensedUntil: DateTime(2027, 1, 30), renewedAt: DateTime(2026, 12, 31)), now: now),
        contains('clock'),
      );
    });
    test('not before it has finished downloading', () {
      expect(store.whyNotPlayable(item(licensedUntil: DateTime(2026, 12, 31), state: DownloadState.downloading), now: now), 'Still downloading');
    });
    test('and what is downloaded survives a restart of the app', () {
      final d = item(licensedUntil: DateTime(2026, 12, 31))..positionSeconds = 1234.5;
      final back = DownloadItem.tryParse(d.toJson())!;
      expect((back.id, back.title, back.state, back.licensedUntil, back.positionSeconds), (d.id, d.title, d.state, d.licensedUntil, 1234.5));
    });
  });

  test('sizes read as people say them', () {
    expect(sizeLabel(1536 * 1024 * 1024), '1.5 GB');
    expect(sizeLabel(300 * 1024 * 1024), '300 MB');
    expect(sizeLabel(0), '');
  });
}
