;; Linear force contribution from VuCarChassis::calculateDragForces.
;; The output vector is an accumulator, as in the original routine.
(func (export "applyChassisDrag")
  (param $x f32) (param $y f32) (param $z f32)
  (param $coefficient f32) (param $contacts i32) (param $force i32)
  (local $speed2 f32) (local $speed f32) (local $magnitude f32)
  (local $fx f32) (local $fy f32) (local $fz f32)
  (local.set $speed2
    (f32.add (f32.add (f32.mul (local.get $x) (local.get $x))
                      (f32.mul (local.get $y) (local.get $y)))
             (f32.mul (local.get $z) (local.get $z))))
  (if (f32.gt (local.get $speed2) (f32.const 0x1p-23))
    (then
      (local.set $speed (f32.sqrt (local.get $speed2)))
      (local.set $magnitude
        (f32.mul (f32.mul (local.get $speed2) (local.get $coefficient))
                 (f32.mul (f32.convert_i32_s (local.get $contacts)) (f32.const -0.25))))
      (local.set $fx (f32.mul (f32.div (local.get $x) (local.get $speed)) (local.get $magnitude)))
      (local.set $fy (f32.mul (f32.div (local.get $y) (local.get $speed)) (local.get $magnitude)))
      (local.set $fz (f32.mul (f32.div (local.get $z) (local.get $speed)) (local.get $magnitude)))))
  (f32.store (local.get $force)
    (f32.add (local.get $fx) (f32.load (local.get $force))))
  (f32.store offset=4 (local.get $force)
    (f32.add (local.get $fy) (f32.load offset=4 (local.get $force))))
  (f32.store offset=8 (local.get $force)
    (f32.add (local.get $fz) (f32.load offset=8 (local.get $force)))))
