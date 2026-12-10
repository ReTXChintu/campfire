import 'dart:typed_data';

import 'package:pointycastle/export.dart';

/// AES-256-CTR from any byte on, which is how a downloaded video is kept on the device: the server
/// encrypts it as it sends it (backend lib/downloads.ts's `cipherAt`) and the player decrypts only
/// the bytes it reads ([OfflineServer]). The counter for byte n is the starting counter plus n ÷ 16,
/// a 128-bit number that wraps, exactly as the server works it out.
class CtrCipher {
  final AESEngine _aes;
  final Uint8List _iv;

  CtrCipher(Uint8List key, Uint8List iv)
      : assert(key.length == 32 && iv.length == 16),
        _iv = Uint8List.fromList(iv),
        _aes = AESEngine()..init(true, KeyParameter(key));

  /// XORs [data] in place with the key stream that starts at byte [offset] of the file.
  void apply(Uint8List data, int offset) {
    var block = offset ~/ 16;
    var skip = offset % 16;
    final counter = Uint8List(16);
    final stream = Uint8List(16);
    _counterAt(block, counter);
    var i = 0;
    while (i < data.length) {
      _aes.processBlock(counter, 0, stream, 0);
      for (var j = skip; j < 16 && i < data.length; j++) {
        data[i++] ^= stream[j];
      }
      skip = 0;
      block++;
      _increment(counter);
    }
  }

  /// The starting counter plus [block], big-endian, wrapping at 2^128.
  void _counterAt(int block, Uint8List out) {
    var carry = block;
    for (var k = 15; k >= 0; k--) {
      final sum = _iv[k] + (carry & 0xff);
      out[k] = sum & 0xff;
      carry = (carry >> 8) + (sum >> 8);
    }
  }

  static void _increment(Uint8List counter) {
    for (var k = 15; k >= 0; k--) {
      counter[k] = (counter[k] + 1) & 0xff;
      if (counter[k] != 0) return;
    }
  }
}
